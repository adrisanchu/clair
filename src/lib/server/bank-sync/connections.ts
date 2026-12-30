import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, inArray, isNull, ne } from 'drizzle-orm';
import { db } from '$lib/server/db/index.js';
import {
	bankAccountLinks,
	bankAccounts,
	bankAuthRequests,
	bankConnections,
	type BankSessionAccount
} from '$lib/server/db/schema.js';
import {
	ASPSP_CACHE_TTL_MS,
	BANK_AUTH_REQUEST_TTL_MIN,
	BANK_SYNC_CALLBACK_PATH,
	EB_DEFAULT_CONSENT_DAYS,
	type BankAuthPurpose
} from '$lib/constants/bank-sync.js';
import {
	createSession,
	deleteSession,
	EbError,
	getAspsps,
	getBalances,
	startAuth,
	type EbCredentials
} from './client.js';
import { loadCredentials } from './credentials.js';
import { hintsFor, pickBalance } from './hints.js';
import type { EbAccount, EbAspsp } from './types.js';

// ─── Connecting a bank ─────────────────────────────────────────────────────
// 1. startConnection: remember a random `state` (hashed), ask Enable Banking for the bank's
//    login URL, send the user there.
// 2. The bank sends the user back to BANK_SYNC_CALLBACK_PATH with `code` + `state`:
//    completeConnection turns the code into a session and links the Clair account to one of the
//    session's bank accounts (automatically when there is one, or on a reconnect).
// 3. linkAccount: the user's pick when the session has several accounts.

export class BankSyncError extends Error {
	constructor(
		message: string,
		readonly status = 400
	) {
		super(message);
	}
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export async function requireCredentials(userId: string): Promise<EbCredentials> {
	const creds = await loadCredentials(userId);
	if (!creds) throw new BankSyncError('Set up your Enable Banking app in Account first', 409);
	return creds;
}

// ── Bank list ──────────────────────────────────────────────────────────────

const aspspCache = new Map<string, { at: number; list: EbAspsp[] }>();

export async function listAspsps(creds: EbCredentials, country: string): Promise<EbAspsp[]> {
	const key = `${creds.appId}:${country}`;
	const hit = aspspCache.get(key);
	if (hit && Date.now() - hit.at < ASPSP_CACHE_TTL_MS) return hit.list;
	const list = await getAspsps(creds, country);
	aspspCache.set(key, { at: Date.now(), list });
	return list;
}

// ── 1. Start ───────────────────────────────────────────────────────────────

export async function startConnection(opts: {
	userId: string;
	account: typeof bankAccounts.$inferSelect;
	aspspName: string;
	aspspCountry: string;
	origin: string;
	/** What to do once back from the bank (default: just link). */
	purpose?: BankAuthPurpose;
}): Promise<{ url: string }> {
	const creds = await requireCredentials(opts.userId);

	const aspsps = await listAspsps(creds, opts.aspspCountry);
	const aspsp = aspsps.find((a) => a.name === opts.aspspName);
	if (!aspsp) throw new BankSyncError(`Unknown bank: ${opts.aspspName}`);

	// Ask for the longest consent the bank allows, up to the PSD2 maximum.
	const maxSeconds = aspsp.maximum_consent_validity ?? EB_DEFAULT_CONSENT_DAYS * 86_400;
	const seconds = Math.min(maxSeconds, EB_DEFAULT_CONSENT_DAYS * 86_400);
	const validUntil = new Date(Date.now() + seconds * 1000);

	const state = randomBytes(32).toString('base64url');
	await db.insert(bankAuthRequests).values({
		stateHash: sha256(state),
		userId: opts.userId,
		workspaceId: opts.account.workspaceId,
		bankAccountId: opts.account.id,
		aspspName: aspsp.name,
		aspspCountry: aspsp.country,
		purpose: opts.purpose ?? 'connect',
		expiresAt: new Date(Date.now() + BANK_AUTH_REQUEST_TTL_MIN * 60_000)
	});

	const res = await startAuth(creds, {
		access: { valid_until: validUntil.toISOString() },
		aspsp: { name: aspsp.name, country: aspsp.country },
		state,
		redirect_url: `${opts.origin}${BANK_SYNC_CALLBACK_PATH}`,
		psu_type: 'personal',
		language: 'es'
	});
	return { url: res.url };
}

// ── 2. Back from the bank ──────────────────────────────────────────────────

function maskAccount(a: EbAccount): BankSessionAccount {
	const iban = a.account_id?.iban?.replace(/\s/g, '') ?? null;
	return {
		uid: a.uid ?? '',
		identificationHash: a.identification_hash ?? null,
		name: a.name ?? null,
		currency: a.currency ?? null,
		ibanLast4: iban && iban.length >= 4 ? iban.slice(-4) : null,
		product: a.product ?? null,
		details: a.details ?? null,
		cashAccountType: a.cash_account_type ?? null,
		usage: (a as { usage?: string | null }).usage ?? null
	};
}

/**
 * Each account's current balance, read while the user is at the callback (so it doesn't use the
 * bank's unattended allowance). Best effort: a bank that refuses leaves the balance out.
 */
async function withBalances(
	creds: EbCredentials,
	accounts: BankSessionAccount[],
	bankProfileId: string | null
): Promise<BankSessionAccount[]> {
	const { balancePreference } = hintsFor(bankProfileId);
	return Promise.all(
		accounts.map(async (a) => {
			try {
				const balances = await getBalances(creds, a.uid);
				const picked = pickBalance(balances, balancePreference);
				return picked
					? {
							...a,
							balance: { amount: picked.amount, currency: picked.currency, date: picked.asOf }
						}
					: a;
			} catch {
				return a;
			}
		})
	);
}

export interface CompletedConnection {
	requestId: string;
	bankAccountId: string;
	/** True when the Clair account is linked; false when the user must pick an account. */
	linked: boolean;
	/** What the user asked to do once back (fetch or preview older history). */
	purpose: BankAuthPurpose;
	accounts: BankSessionAccount[];
}

export async function completeConnection(opts: {
	userId: string;
	state: string;
	code: string;
}): Promise<CompletedConnection> {
	const request = await db.query.bankAuthRequests.findFirst({
		where: and(
			eq(bankAuthRequests.stateHash, sha256(opts.state)),
			eq(bankAuthRequests.userId, opts.userId),
			isNull(bankAuthRequests.usedAt),
			gt(bankAuthRequests.expiresAt, new Date())
		)
	});
	if (!request)
		throw new BankSyncError('This bank login link expired or was already used. Try again.');

	// One use: mark it before anything else can replay the code.
	await db
		.update(bankAuthRequests)
		.set({ usedAt: new Date() })
		.where(eq(bankAuthRequests.id, request.id));

	const creds = await requireCredentials(opts.userId);
	const session = await createSession(creds, opts.code);
	const shared = session.accounts.map(maskAccount).filter((a) => a.uid);
	if (shared.length === 0) {
		await deleteSession(creds, session.session_id).catch(() => {});
		throw new BankSyncError('The bank did not share any account. Try again and select an account.');
	}
	const target = await db.query.bankAccounts.findFirst({
		where: eq(bankAccounts.id, request.bankAccountId),
		columns: { bankProfileId: true }
	});
	const accounts = await withBalances(creds, shared, target?.bankProfileId ?? null);

	const [connection] = await db
		.insert(bankConnections)
		.values({
			userId: opts.userId,
			workspaceId: request.workspaceId,
			aspspName: session.aspsp?.name ?? request.aspspName,
			aspspCountry: session.aspsp?.country ?? request.aspspCountry,
			sessionId: session.session_id,
			validUntil: session.access?.valid_until ? new Date(session.access.valid_until) : null
		})
		.returning({ id: bankConnections.id });

	await db
		.update(bankAuthRequests)
		.set({ connectionId: connection.id, sessionAccounts: accounts })
		.where(eq(bankAuthRequests.id, request.id));

	// Reconnect: every account already linked through this user's earlier connections to the same
	// bank moves to the new session, matched by its stable identification hash.
	await relinkByHash(opts.userId, connection.id, request.aspspName, accounts);

	const current = await db.query.bankAccountLinks.findFirst({
		where: eq(bankAccountLinks.bankAccountId, request.bankAccountId)
	});
	let linked = current?.connectionId === connection.id;
	if (!linked && accounts.length === 1) {
		await upsertLink(request.bankAccountId, connection.id, accounts[0]);
		linked = true;
	}
	await dropEmptyConnections(opts.userId, creds);

	return {
		requestId: request.id,
		bankAccountId: request.bankAccountId,
		linked,
		accounts,
		purpose: request.purpose
	};
}

async function relinkByHash(
	userId: string,
	connectionId: string,
	aspspName: string,
	accounts: BankSessionAccount[]
): Promise<void> {
	const byHash = new Map(
		accounts.filter((a) => a.identificationHash).map((a) => [a.identificationHash!, a])
	);
	if (byHash.size === 0) return;
	const links = await db
		.select({ link: bankAccountLinks, connection: bankConnections })
		.from(bankAccountLinks)
		.innerJoin(bankConnections, eq(bankAccountLinks.connectionId, bankConnections.id))
		.where(and(eq(bankConnections.userId, userId), eq(bankConnections.aspspName, aspspName)));
	for (const { link } of links) {
		const match = link.identificationHash ? byHash.get(link.identificationHash) : undefined;
		if (match && link.connectionId !== connectionId)
			await db
				.update(bankAccountLinks)
				.set({ connectionId, accountUid: match.uid, ...describedBy(match) })
				.where(eq(bankAccountLinks.id, link.id));
	}
}

/** The link columns that describe the bank account (name, type, digits, balance). */
function describedBy(account: BankSessionAccount) {
	return {
		product: account.product ?? null,
		cashAccountType: account.cashAccountType ?? null,
		ibanLast4: account.ibanLast4,
		...(account.balance
			? {
					lastBalance: account.balance.amount.toFixed(4),
					lastBalanceDate: account.balance.date
						? new Date(`${account.balance.date}T00:00:00Z`)
						: new Date()
				}
			: {})
	};
}

async function upsertLink(
	bankAccountId: string,
	connectionId: string,
	account: BankSessionAccount
) {
	const values = {
		bankAccountId,
		connectionId,
		accountUid: account.uid,
		identificationHash: account.identificationHash,
		...describedBy(account)
	};
	await db
		.insert(bankAccountLinks)
		.values(values)
		.onConflictDoUpdate({
			target: bankAccountLinks.bankAccountId,
			// A different bank account: start its sync window over.
			set: { ...values, syncedThrough: null, lastSyncedAt: null, lastSyncSummary: null }
		});
	// Remember the account's IBAN digits for transfer matching when Clair has none yet.
	if (account.ibanLast4)
		await db
			.update(bankAccounts)
			.set({ ibanLast4: account.ibanLast4 })
			.where(and(eq(bankAccounts.id, bankAccountId), isNull(bankAccounts.ibanLast4)));
}

/** Connections of this user that no account uses any more: close at the bank, then delete. */
async function dropEmptyConnections(userId: string, creds: EbCredentials | null) {
	const conns = await db.query.bankConnections.findMany({
		where: eq(bankConnections.userId, userId),
		with: { links: { columns: { id: true } } }
	});
	// Keep connections still waiting for the user's account pick (created in the last hour).
	const recent = Date.now() - 60 * 60_000;
	for (const c of conns) {
		if (c.links.length > 0 || c.createdAt.getTime() > recent) continue;
		if (creds) await deleteSession(creds, c.sessionId).catch(() => {});
		await db.delete(bankConnections).where(eq(bankConnections.id, c.id));
	}
}

// ── 3. The user's pick ─────────────────────────────────────────────────────

export async function getPendingPick(userId: string, requestId: string) {
	const request = await db.query.bankAuthRequests.findFirst({
		where: and(eq(bankAuthRequests.id, requestId), eq(bankAuthRequests.userId, userId))
	});
	if (!request?.connectionId || !request.sessionAccounts) return null;
	const account = await db.query.bankAccounts.findFirst({
		where: eq(bankAccounts.id, request.bankAccountId),
		columns: { id: true, displayName: true, ibanLast4: true, currentBalance: true, currency: true }
	});
	if (!account) return null;

	// Bank accounts already feeding another Clair account (matched by their stable hash).
	const hashes = request.sessionAccounts
		.map((a) => a.identificationHash)
		.filter((h): h is string => !!h);
	const elsewhere =
		hashes.length === 0
			? []
			: await db
					.select({
						hash: bankAccountLinks.identificationHash,
						displayName: bankAccounts.displayName
					})
					.from(bankAccountLinks)
					.innerJoin(bankAccounts, eq(bankAccounts.id, bankAccountLinks.bankAccountId))
					.where(
						and(
							inArray(bankAccountLinks.identificationHash, hashes),
							ne(bankAccountLinks.bankAccountId, account.id)
						)
					);
	const linkedTo = new Map(elsewhere.map((e) => [e.hash, e.displayName]));
	const accounts = request.sessionAccounts.map((a) => ({
		...a,
		linkedTo: (a.identificationHash && linkedTo.get(a.identificationHash)) || null
	}));
	return { request, account, accounts, suggestedUid: suggestPick(account, accounts) };
}

/**
 * The bank account most likely to be this Clair account, among those not linked elsewhere and in
 * its currency (when any is): same last 4 IBAN digits, else the same balance, else the only one
 * left. Null when nothing stands out.
 */
export function suggestPick(
	account: { ibanLast4: string | null; currentBalance: string; currency: string },
	accounts: (BankSessionAccount & { linkedTo: string | null })[]
): string | null {
	// Revolut shares one IBAN across its currency pockets: the currency narrows them down first.
	// When the bank has the account's currency, only those pockets count (even if all are linked).
	const inCurrency = accounts.some((a) => a.currency === account.currency)
		? accounts.filter((a) => a.currency === account.currency)
		: accounts;
	const free = inCurrency.filter((a) => !a.linkedTo);
	const byDigits = free.filter((a) => account.ibanLast4 && a.ibanLast4 === account.ibanLast4);
	if (byDigits.length === 1) return byDigits[0].uid;
	const balance = Number(account.currentBalance);
	const byBalance = free.filter((a) => a.balance && Math.abs(a.balance.amount - balance) < 0.005);
	if (byBalance.length === 1) return byBalance[0].uid;
	return free.length === 1 ? free[0].uid : null;
}

export async function linkAccount(opts: {
	userId: string;
	requestId: string;
	uid: string;
	confirmMismatch: boolean;
}): Promise<{ bankAccountId: string; purpose: BankAuthPurpose }> {
	const pick = await getPendingPick(opts.userId, opts.requestId);
	if (!pick) throw new BankSyncError('This bank connection is no longer pending', 404);
	const chosen = pick.accounts.find((a) => a.uid === opts.uid);
	if (!chosen) throw new BankSyncError('Unknown bank account');
	if (chosen.linkedTo)
		throw new BankSyncError(`That account already feeds ${chosen.linkedTo}.`, 409);
	// Only a real conflict: another shared account carries the Clair account's digits. Digits that
	// match none of them are likely a placeholder; the account card offers to update them.
	const digitsPointElsewhere =
		!!pick.account.ibanLast4 &&
		chosen.ibanLast4 !== pick.account.ibanLast4 &&
		pick.accounts.some((a) => a.ibanLast4 === pick.account.ibanLast4);
	if (!opts.confirmMismatch && digitsPointElsewhere)
		throw new BankSyncError(
			`That account ends in ${chosen.ibanLast4}, but ${pick.account.displayName} ends in ${pick.account.ibanLast4}.`,
			409
		);
	await upsertLink(pick.account.id, pick.request.connectionId!, chosen);
	return { bankAccountId: pick.account.id, purpose: pick.request.purpose };
}

// ── Disconnect ─────────────────────────────────────────────────────────────

/** Stop syncing an account. Its transactions stay; the bank session closes when unused. */
export async function disconnectAccount(bankAccountId: string): Promise<void> {
	const link = await db.query.bankAccountLinks.findFirst({
		where: eq(bankAccountLinks.bankAccountId, bankAccountId),
		with: { connection: true }
	});
	if (!link) return;
	await db.delete(bankAccountLinks).where(eq(bankAccountLinks.id, link.id));
	const others = await db.query.bankAccountLinks.findFirst({
		where: eq(bankAccountLinks.connectionId, link.connectionId),
		columns: { id: true }
	});
	if (others) return;
	const creds = await loadCredentials(link.connection.userId).catch(() => null);
	if (creds) await deleteSession(creds, link.connection.sessionId).catch(() => {});
	await db.delete(bankConnections).where(eq(bankConnections.id, link.connectionId));
}

/** Before a user removes their app: close every session it opened (links go with them). */
export async function disconnectAllForUser(userId: string): Promise<void> {
	const creds = await loadCredentials(userId).catch(() => null);
	const conns = await db.query.bankConnections.findMany({
		where: eq(bankConnections.userId, userId)
	});
	for (const c of conns) {
		if (creds) await deleteSession(creds, c.sessionId).catch(() => {});
		await db.delete(bankConnections).where(eq(bankConnections.id, c.id));
	}
}

/** Turn an API failure into a message for the user. */
export function describeError(e: unknown): string {
	if (e instanceof BankSyncError) return e.message;
	if (e instanceof EbError) {
		if (e.sessionGone) return 'The bank consent has expired or was revoked. Reconnect the account.';
		if (e.code === 'RATE_LIMITED')
			return 'The bank limits how often Clair can read it. Try again later.';
		return `Enable Banking: ${e.message}`;
	}
	return e instanceof Error ? e.message : 'Unknown error';
}

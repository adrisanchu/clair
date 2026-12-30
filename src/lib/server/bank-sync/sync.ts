import { eq } from 'drizzle-orm';
import { db } from '$lib/server/db/index.js';
import {
	bankAccountLinks,
	bankAccounts,
	bankConnections,
	type BankSyncSummary
} from '$lib/server/db/schema.js';
import {
	CONSENT_WARNING_DAYS,
	HISTORY_WINDOW_MIN,
	isBankSyncProfile,
	SYNC_OVERLAP_DAYS,
	type BankConnectionStatus
} from '$lib/constants/bank-sync.js';
import { ingestRows, type IngestResult } from '$lib/server/import/ingest.js';
import {
	EbError,
	getAccountDetails,
	getAllTransactions,
	getBalances,
	getSession
} from './client.js';
import { loadCredentials } from './credentials.js';
import { isBankSyncConfigured } from './crypto.js';
import { BankSyncError, describeError } from './connections.js';
import { hintsFor, pickBalance } from './hints.js';
import { normalizeAll } from './normalize.js';

// ─── Sync now ──────────────────────────────────────────────────────────────
// Read the bank's rows since the last sync (minus a few days of overlap), anchor the balance and
// hand everything to the same import core as a file upload. Manual only: no cron.
//
// History: the first sync, and a "Fetch older history" run, ask for everything the bank shares
// (`strategy: 'longest'`, no date_from). Banks only share more than 90 days for about an hour
// after the user logs in (HISTORY_WINDOW_MIN), so a history run outside it asks to log in again.

const DAY_MS = 86_400_000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

export type SyncMode = 'incremental' | 'history';

export type SyncResult =
	| ({ ok: true; fetched: number; mode: SyncMode; oldest: string | null } & IngestResult)
	| { ok: false; needsReconnect: boolean; needsFreshLogin?: boolean; message: string };

/** When the bank stops sharing history older than 90 days, after a login at `authorizedAt`. */
export function historyWindowEnd(authorizedAt: Date, bankProfileId: string | null): Date {
	const minutes = hintsFor(bankProfileId).historyWindowMin ?? HISTORY_WINDOW_MIN;
	return new Date(authorizedAt.getTime() + minutes * 60_000);
}

/** True while the bank still shares history older than 90 days after the last login. */
export function withinHistoryWindow(
	authorizedAt: Date,
	bankProfileId: string | null,
	now = Date.now()
): boolean {
	return now < historyWindowEnd(authorizedAt, bankProfileId).getTime();
}

export async function syncAccount(opts: {
	bankAccountId: string;
	userId: string;
	accessibleIds: string[];
	/** 'history' reads everything the bank shares; the default reads since the last sync. */
	mode?: SyncMode;
}): Promise<SyncResult> {
	const link = await db.query.bankAccountLinks.findFirst({
		where: eq(bankAccountLinks.bankAccountId, opts.bankAccountId),
		with: { connection: true, bankAccount: true }
	});
	if (!link) throw new BankSyncError('This account is not connected to a bank', 404);
	const { connection, bankAccount: account } = link;

	// The connection signs with the credentials of whoever connected it.
	const creds = await loadCredentials(connection.userId);
	if (!creds)
		return fail(
			connection.id,
			'error',
			false,
			'The Enable Banking app that connected this account was removed.'
		);

	try {
		const session = await getSession(creds, connection.sessionId);
		if (session.status !== 'AUTHORIZED') {
			const status: BankConnectionStatus = session.status === 'REVOKED' ? 'revoked' : 'expired';
			return fail(
				connection.id,
				status,
				true,
				'The bank consent has ended. Reconnect the account.'
			);
		}

		// The first sync is a history run too: everything the bank gives, not just recent days.
		const mode: SyncMode =
			opts.mode === 'history' || !link.syncedThrough ? 'history' : 'incremental';
		// The connection row is created right after the bank login, so its age is the window's.
		if (
			opts.mode === 'history' &&
			!withinHistoryWindow(connection.createdAt, account.bankProfileId)
		)
			return {
				ok: false,
				needsReconnect: false,
				needsFreshLogin: true,
				message:
					'Banks share older history only for a short time after you log in. Log in at the bank again to fetch it.'
			};
		const txs = await getAllTransactions(
			creds,
			link.accountUid,
			mode === 'history'
				? { strategy: 'longest' }
				: {
						dateFrom: isoDay(new Date(link.syncedThrough!.getTime() - SYNC_OVERLAP_DAYS * DAY_MS)),
						strategy: 'default'
					}
		);
		const hints = hintsFor(account.bankProfileId);
		const rows = normalizeAll(txs, hints);
		const balance = pickBalance(await getBalances(creds, link.accountUid), hints.balancePreference);

		const result = await ingestRows({
			account,
			rows,
			skippedCount: txs.length - rows.length,
			userId: opts.userId,
			accessibleIds: opts.accessibleIds,
			source: 'bank_sync',
			label: `${mode === 'history' ? 'Bank history' : 'Bank sync'} ${isoDay(new Date())}`,
			bankProfileId: account.bankProfileId ?? 'bank_sync',
			balance
		});

		const posted = rows.filter((r) => r.status === 'posted').map((r) => r.accountingDate.getTime());
		const latest = posted.length > 0 ? new Date(Math.max(...posted)) : null;
		const oldest = posted.length > 0 ? new Date(Math.min(...posted)) : null;
		const historyFrom =
			oldest && (!link.historyFrom || oldest < link.historyFrom) ? oldest : link.historyFrom;
		const syncedThrough =
			latest && (!link.syncedThrough || latest > link.syncedThrough) ? latest : link.syncedThrough;
		await db
			.update(bankAccountLinks)
			.set({
				syncedThrough: syncedThrough ?? new Date(),
				historyFrom,
				lastSyncedAt: new Date(),
				...(balance
					? {
							lastBalance: balance.amount.toFixed(4),
							lastBalanceDate: balance.asOf ? new Date(`${balance.asOf}T00:00:00Z`) : new Date()
						}
					: {}),
				lastSyncSummary: {
					mode,
					oldest: oldest ? isoDay(oldest) : null,
					fetched: txs.length,
					imported: result.imported,
					updated: result.statusUpdates,
					flagged: result.flagged,
					duplicates: result.duplicates,
					uploadId: result.uploadId
				},
				// Links made before the bank's description was kept: read it once (the user is here).
				...(link.product === null ? await describeAccount(creds, link.accountUid) : {})
			})
			.where(eq(bankAccountLinks.id, link.id));
		await db
			.update(bankConnections)
			.set({ status: 'active', lastError: null })
			.where(eq(bankConnections.id, connection.id));

		return {
			ok: true,
			fetched: txs.length,
			mode,
			oldest: oldest ? isoDay(oldest) : null,
			...result
		};
	} catch (e) {
		if (e instanceof EbError && e.sessionGone)
			return fail(connection.id, 'expired', true, describeError(e));
		if (e instanceof EbError) return fail(connection.id, 'error', false, describeError(e));
		throw e;
	}
}

/** Product, type and IBAN digits from /details; nothing when the bank refuses. */
async function describeAccount(creds: Parameters<typeof getAccountDetails>[0], uid: string) {
	try {
		const d = await getAccountDetails(creds, uid);
		const iban = d.account_id?.iban?.replace(/\s/g, '') ?? '';
		return {
			product: d.product ?? d.details ?? '', // '' = asked, the bank has none: don't ask again
			cashAccountType: d.cash_account_type ?? null,
			...(iban.length >= 4 ? { ibanLast4: iban.slice(-4) } : {})
		};
	} catch {
		return {};
	}
}

async function fail(
	connectionId: string,
	status: BankConnectionStatus,
	needsReconnect: boolean,
	message: string
): Promise<SyncResult> {
	await db
		.update(bankConnections)
		.set({ status, lastError: message })
		.where(eq(bankConnections.id, connectionId));
	return { ok: false, needsReconnect, message };
}

// ── What the account page shows ────────────────────────────────────────────

export interface BankSyncState {
	/** The server has an encryption key and the account's bank is supported. */
	available: boolean;
	/** The viewer has their own Enable Banking app saved. */
	hasCredentials: boolean;
	link: {
		aspspName: string;
		aspspCountry: string;
		status: BankConnectionStatus;
		validUntil: Date | null;
		lastSyncedAt: Date | null;
		syncedThrough: Date | null;
		lastError: string | null;
		connectedByMe: boolean;
		/** The bank account as the bank describes it. */
		product: string | null;
		cashAccountType: string | null;
		ibanLast4: string | null;
		/** The balance the bank reported at the last connect or sync. */
		lastBalance: number | null;
		lastBalanceDate: Date | null;
		lastSyncSummary: BankSyncSummary | null;
		/** Oldest booking day the bank has returned. */
		historyFrom: Date | null;
		/** When the user last logged in at the bank (the history window starts here). */
		authorizedAt: Date;
		/** The bank still shares history older than 90 days (a short time after login). */
		historyWindowOpen: boolean;
		/** When it stops: the card closes the window live, without a reload. */
		historyWindowEndsAt: Date;
	} | null;
}

export async function getBankSyncState(
	account: Pick<typeof bankAccounts.$inferSelect, 'id' | 'bankProfileId' | 'accountType'>,
	userId: string
): Promise<BankSyncState> {
	const available =
		isBankSyncConfigured() &&
		account.accountType === 'bank' &&
		isBankSyncProfile(account.bankProfileId);
	if (!available) return { available: false, hasCredentials: false, link: null };

	const [creds, link] = await Promise.all([
		db.query.bankSyncCredentials.findFirst({
			where: (c, { eq }) => eq(c.userId, userId),
			columns: { id: true }
		}),
		db.query.bankAccountLinks.findFirst({
			where: eq(bankAccountLinks.bankAccountId, account.id),
			with: { connection: true }
		})
	]);
	const validUntil = link?.connection.validUntil ?? null;
	const expired = !!validUntil && validUntil.getTime() < Date.now();
	return {
		available,
		hasCredentials: !!creds,
		link: link
			? {
					aspspName: link.connection.aspspName,
					aspspCountry: link.connection.aspspCountry,
					status:
						expired && link.connection.status === 'active' ? 'expired' : link.connection.status,
					validUntil,
					lastSyncedAt: link.lastSyncedAt,
					syncedThrough: link.syncedThrough,
					lastError: link.connection.lastError,
					connectedByMe: link.connection.userId === userId,
					product: link.product || null, // '' = the bank has none
					cashAccountType: link.cashAccountType,
					ibanLast4: link.ibanLast4,
					lastBalance: link.lastBalance === null ? null : Number(link.lastBalance),
					lastBalanceDate: link.lastBalanceDate,
					lastSyncSummary: link.lastSyncSummary,
					historyFrom: link.historyFrom,
					authorizedAt: link.connection.createdAt,
					historyWindowOpen: withinHistoryWindow(link.connection.createdAt, account.bankProfileId),
					historyWindowEndsAt: historyWindowEnd(link.connection.createdAt, account.bankProfileId)
				}
			: null
	};
}

// ── What each account card shows ───────────────────────────────────────────

/** A compact bank sync state for the accounts list (one query for every card). */
export type BankSyncBadge =
	| {
			state: 'synced' | 'attention';
			aspspName: string;
			product: string | null;
			lastSyncedAt: Date | null;
			/** Whole days until the consent ends (negative = ended); null when unknown. */
			daysLeft: number | null;
			needsReconnect: boolean;
	  }
	| { state: 'available' }
	| { state: 'none' };

export async function getBankSyncBadges(
	accounts: Pick<typeof bankAccounts.$inferSelect, 'id' | 'bankProfileId' | 'accountType'>[]
): Promise<Map<string, BankSyncBadge>> {
	const out = new Map<string, BankSyncBadge>();
	const ids = accounts.map((a) => a.id);
	const links =
		ids.length === 0
			? []
			: await db.query.bankAccountLinks.findMany({
					where: (l, { inArray }) => inArray(l.bankAccountId, ids),
					with: { connection: true }
				});
	const byAccount = new Map(links.map((l) => [l.bankAccountId, l]));
	const configured = isBankSyncConfigured();

	for (const a of accounts) {
		const link = byAccount.get(a.id);
		if (link) {
			const validUntil = link.connection.validUntil;
			const daysLeft = validUntil ? Math.floor((validUntil.getTime() - Date.now()) / DAY_MS) : null;
			const needsReconnect =
				link.connection.status !== 'active' || (daysLeft !== null && daysLeft < 0);
			out.set(a.id, {
				state:
					needsReconnect || (daysLeft !== null && daysLeft <= CONSENT_WARNING_DAYS)
						? 'attention'
						: 'synced',
				aspspName: link.connection.aspspName,
				product: link.product || null,
				lastSyncedAt: link.lastSyncedAt,
				daysLeft,
				needsReconnect
			});
		} else if (configured && a.accountType === 'bank' && isBankSyncProfile(a.bankProfileId)) {
			out.set(a.id, { state: 'available' });
		} else {
			out.set(a.id, { state: 'none' });
		}
	}
	return out;
}

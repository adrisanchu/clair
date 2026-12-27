import { eq } from 'drizzle-orm';
import { db } from '$lib/server/db/index.js';
import { bankAccountLinks, bankAccounts, bankConnections } from '$lib/server/db/schema.js';
import {
	FIRST_SYNC_LOOKBACK_DAYS,
	isBankSyncProfile,
	SYNC_OVERLAP_DAYS,
	type BankConnectionStatus
} from '$lib/constants/bank-sync.js';
import { ingestRows, type IngestResult } from '$lib/server/import/ingest.js';
import { EbError, getAllTransactions, getBalances, getSession } from './client.js';
import { loadCredentials } from './credentials.js';
import { isBankSyncConfigured } from './crypto.js';
import { BankSyncError, describeError } from './connections.js';
import { hintsFor, pickBalance } from './hints.js';
import { normalizeAll } from './normalize.js';

// ─── Sync now ──────────────────────────────────────────────────────────────
// Read the bank's rows since the last sync (minus a few days of overlap), anchor the balance and
// hand everything to the same import core as a file upload. Manual only: no cron.

const DAY_MS = 86_400_000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

export type SyncResult =
	| ({ ok: true; fetched: number } & IngestResult)
	| { ok: false; needsReconnect: boolean; message: string };

export async function syncAccount(opts: {
	bankAccountId: string;
	userId: string;
	accessibleIds: string[];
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

		const firstSync = !link.syncedThrough;
		const from = firstSync
			? new Date(Date.now() - FIRST_SYNC_LOOKBACK_DAYS * DAY_MS)
			: new Date(link.syncedThrough!.getTime() - SYNC_OVERLAP_DAYS * DAY_MS);
		const txs = await getAllTransactions(creds, link.accountUid, {
			dateFrom: isoDay(from),
			strategy: firstSync ? 'longest' : 'default'
		});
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
			label: `Bank sync ${isoDay(new Date())}`,
			bankProfileId: account.bankProfileId ?? 'bank_sync',
			balance
		});

		const posted = rows.filter((r) => r.status === 'posted').map((r) => r.accountingDate.getTime());
		const latest = posted.length > 0 ? new Date(Math.max(...posted)) : null;
		const syncedThrough =
			latest && (!link.syncedThrough || latest > link.syncedThrough) ? latest : link.syncedThrough;
		await db
			.update(bankAccountLinks)
			.set({ syncedThrough: syncedThrough ?? new Date(), lastSyncedAt: new Date() })
			.where(eq(bankAccountLinks.id, link.id));
		await db
			.update(bankConnections)
			.set({ status: 'active', lastError: null })
			.where(eq(bankConnections.id, connection.id));

		return { ok: true, fetched: txs.length, ...result };
	} catch (e) {
		if (e instanceof EbError && e.sessionGone)
			return fail(connection.id, 'expired', true, describeError(e));
		if (e instanceof EbError) return fail(connection.id, 'error', false, describeError(e));
		throw e;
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
		status: BankConnectionStatus;
		validUntil: Date | null;
		lastSyncedAt: Date | null;
		syncedThrough: Date | null;
		lastError: string | null;
		connectedByMe: boolean;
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
					status:
						expired && link.connection.status === 'active' ? 'expired' : link.connection.status,
					validUntil,
					lastSyncedAt: link.lastSyncedAt,
					syncedThrough: link.syncedThrough,
					lastError: link.connection.lastError,
					connectedByMe: link.connection.userId === userId
				}
			: null
	};
}

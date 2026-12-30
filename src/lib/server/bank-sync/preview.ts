import { eq, inArray } from 'drizzle-orm';
import { db } from '$lib/server/db/index.js';
import { bankAccountLinks, transactions } from '$lib/server/db/schema.js';
import { CARD_STATEMENT_PATTERN, PREVIEW_LOOKBACK_DAYS } from '$lib/constants/bank-sync.js';
import { mccLabel } from '$lib/constants/mcc.js';
import { classifyBatch } from '$lib/server/dedup.js';
import type { NormalizedTransaction } from '$lib/server/parsers/types.js';
import { getAllTransactions, getBalances, getSession } from './client.js';
import { loadCredentials } from './credentials.js';
import { BankSyncError } from './connections.js';
import { hintsFor, pickBalance, remittanceLines } from './hints.js';
import { skipReason, toNormalized } from './normalize.js';
import { withinHistoryWindow } from './sync.js';
import type { EbTransaction } from './types.js';

// ─── Preview: what a sync would do, without doing it ───────────────────────
// Reads the bank's last PREVIEW_LOOKBACK_DAYS days (or, with `history`, everything the bank
// shares: only within HISTORY_WINDOW_MIN of the last bank login) and runs the same conversion and the same
// dedup as Sync now (classifyBatch only reads), so the user can check the rows, the vendors and
// what is already in Clair before anything is written. Nothing is stored, not even the sync date.

export type PreviewOutcome = 'new' | 'in_clair' | 'update' | 'review' | 'not_imported';

export interface PreviewRow {
	bookingDate: string | null;
	valueDate: string | null;
	status: 'posted' | 'pending' | 'not_imported';
	amount: number;
	currency: string;
	description: string;
	notes: string | null;
	counterparty: string | null;
	counterpartyIbanLast4: string | null;
	mcc: string | null;
	mccLabel: string | null;
	bankCode: string | null;
	remittance: string[];
	providerRef: string | null;
	transferCandidate: boolean;
	cardStatement: boolean;
	outcome: PreviewOutcome;
	/** The Clair row it matched, when it did. */
	match: { id: string; description: string; date: string } | null;
	/** An earlier sync's review row for it would be removed (it matched its real twin). */
	replacesReview: boolean;
	/** Why it would not be imported (outcome 'not_imported'). */
	skipReason: string | null;
}

export interface BankSyncPreview {
	mode: 'recent' | 'history';
	/** The first day asked for (recent), or null when everything was asked for (history). */
	dateFrom: string | null;
	/** Oldest booking day the bank returned. */
	oldest: string | null;
	balance: { amount: number; currency: string; asOf: string | null } | null;
	rows: PreviewRow[];
}

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/** HTTP status for "log in at the bank again first": the client offers a reconnect. */
export const NEEDS_FRESH_LOGIN = 412;

export async function previewAccount(
	bankAccountId: string,
	opts: { history?: boolean } = {}
): Promise<BankSyncPreview> {
	const link = await db.query.bankAccountLinks.findFirst({
		where: eq(bankAccountLinks.bankAccountId, bankAccountId),
		with: { connection: true, bankAccount: true }
	});
	if (!link) throw new BankSyncError('This account is not connected to a bank', 404);
	const creds = await loadCredentials(link.connection.userId);
	if (!creds)
		throw new BankSyncError('The Enable Banking app that connected this account was removed.', 409);

	const session = await getSession(creds, link.connection.sessionId);
	if (session.status !== 'AUTHORIZED')
		throw new BankSyncError('The bank consent has ended. Reconnect the account.', 409);

	if (
		opts.history &&
		!withinHistoryWindow(link.connection.createdAt, link.bankAccount.bankProfileId)
	)
		throw new BankSyncError(
			'Banks share older history only for a short time after you log in. Log in at the bank again to see it.',
			NEEDS_FRESH_LOGIN
		);
	const dateFrom = opts.history
		? null
		: day(new Date(Date.now() - PREVIEW_LOOKBACK_DAYS * 86_400_000))!;
	const hints = hintsFor(link.bankAccount.bankProfileId);
	const [txs, balances] = await Promise.all([
		getAllTransactions(creds, link.accountUid, dateFrom ? { dateFrom } : { strategy: 'longest' }),
		getBalances(creds, link.accountUid)
	]);

	// Convert, keeping each row next to its raw transaction (dropped rows stay visible).
	const converted = txs.map((tx, i) => ({ tx, row: toNormalized(tx, i, hints) }));
	const rows = converted.filter(
		(c): c is { tx: EbTransaction; row: NormalizedTransaction } => !!c.row
	);
	const results = await classifyBatch(
		rows.map((c) => c.row),
		bankAccountId
	);

	const matchedIds = [...new Set(results.map((r) => r.existingId).filter((x): x is string => !!x))];
	const matched = new Map(
		matchedIds.length === 0
			? []
			: (
					await db
						.select({
							id: transactions.id,
							description: transactions.description,
							date: transactions.accountingDate
						})
						.from(transactions)
						.where(inArray(transactions.id, matchedIds))
				).map((m) => [m.id, { id: m.id, description: m.description, date: day(m.date)! }])
	);

	const outcomeOf = new Map(
		rows.map((c, i) => {
			const r = results[i];
			const outcome: PreviewOutcome =
				r.action === 'insert'
					? 'new'
					: r.action === 'review'
						? 'review'
						: r.action === 'skip'
							? 'in_clair'
							: 'update';
			return [
				c.tx,
				{
					outcome,
					match: r.existingId ? (matched.get(r.existingId) ?? null) : null,
					replacesReview: !!r.supersedes
				}
			];
		})
	);

	const previewRows: PreviewRow[] = converted.map(({ tx, row }) => {
		const lines = remittanceLines(tx);
		const description = row?.description ?? hints.description(tx);
		const code = [
			tx.bank_transaction_code?.code,
			tx.bank_transaction_code?.sub_code,
			tx.bank_transaction_code?.description
		]
			.filter(Boolean)
			.join(' · ');
		const magnitude = Math.abs(Number(tx.transaction_amount?.amount)) || 0;
		const o = outcomeOf.get(tx);
		return {
			bookingDate: tx.booking_date ?? tx.transaction_date ?? null,
			valueDate: tx.value_date ?? null,
			status: row ? (row.status === 'pending' ? 'pending' : 'posted') : 'not_imported',
			amount: row?.amount ?? (tx.credit_debit_indicator === 'DBIT' ? -magnitude : magnitude),
			currency: tx.transaction_amount?.currency ?? 'EUR',
			description,
			notes: row?.notes ?? null,
			counterparty: row?.counterpartyName ?? null,
			counterpartyIbanLast4: row?.counterpartyIbanLast4 ?? null,
			mcc: tx.merchant_category_code ?? null,
			mccLabel: mccLabel(tx.merchant_category_code),
			bankCode: code || null,
			remittance: lines,
			providerRef: tx.entry_reference ?? null,
			transferCandidate: row?.isTransferCandidate ?? false,
			cardStatement: CARD_STATEMENT_PATTERN.test([description, ...lines].join(' ')),
			outcome: o?.outcome ?? 'not_imported',
			match: o?.match ?? null,
			replacesReview: o?.replacesReview ?? false,
			skipReason: row ? null : (skipReason(tx) ?? 'Not importable')
		};
	});
	previewRows.sort((a, b) => (b.bookingDate ?? '').localeCompare(a.bookingDate ?? ''));
	const dates = previewRows
		.filter((r) => r.status !== 'not_imported' && r.bookingDate)
		.map((r) => r.bookingDate!);

	return {
		mode: opts.history ? 'history' : 'recent',
		dateFrom,
		oldest: dates.length > 0 ? dates.reduce((a, b) => (a < b ? a : b)) : null,
		balance: pickBalance(balances, hints.balancePreference),
		rows: previewRows
	};
}

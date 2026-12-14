import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from './db/index.js';
import { transactions, bankAccounts } from './db/schema.js';
import { eurSumSql } from './db/queries.js';
import { propagateRateToAccount } from './currency-converter.js';
import { PRIMARY_CURRENCY } from '$lib/currencies.js';

/**
 * Earliest accounting date (UTC) among an account's real (non-opening) transactions, or null
 * when it has none. The opening row is dated one day before this.
 */
async function earliestRealDate(bankAccountId: string): Promise<Date | null> {
	const [{ min }] = await db
		.select({ min: sql<Date | null>`MIN(${transactions.accountingDate})` })
		.from(transactions)
		.where(
			and(eq(transactions.bankAccountId, bankAccountId), eq(transactions.isOpeningBalance, false))
		);
	return min ?? null;
}

/**
 * Set the account's balance from a known reading, so the opening row is whatever makes the
 * ledger reproduce it:
 *
 *   opening = balance − Σ posted real rows dated on or before `asOf`
 *
 * `asOf` is the date the reading was taken (`yyyy-MM-dd`) — e.g. the last row of a bank file
 * whose `Saldo` column gave the closing balance. Pass `null` for "right now" (every row counts).
 * Because the rule subtracts only rows up to `asOf`, later rows already in the ledger still
 * apply on top: current_balance = balance + Σ rows after `asOf`. Re-anchoring with the same
 * reading is therefore idempotent, and anchoring from an older file never double-counts.
 *
 * Only posted rows count, matching refreshCurrentBalance.
 */
export async function anchorBalance(
	bankAccountId: string,
	balance: number,
	asOf: string | null,
	userId: string
): Promise<void> {
	const asOfCond = asOf ? sql`AND ${transactions.accountingDate}::date <= ${asOf}::date` : sql``;
	const [{ sum }] = await db
		.select({ sum: sql<string>`COALESCE(SUM(${transactions.amount}), 0)` })
		.from(transactions)
		.where(
			sql`${transactions.bankAccountId} = ${bankAccountId}
				AND ${transactions.isOpeningBalance} = false
				AND ${transactions.status} = 'posted' ${asOfCond}`
		);

	const opening = balance - parseFloat(sum);
	const earliest = await earliestRealDate(bankAccountId);
	const dateAnchor = earliest ?? (asOf ? new Date(`${asOf}T00:00:00Z`) : new Date());
	await upsertOpeningBalance(bankAccountId, opening, dateAnchor, userId);
	await refreshAccountDerived(bankAccountId);
}

/**
 * Set the opening balance directly (the amount in effect before the account's first real row),
 * then refresh the derived totals so current_balance reflects it. Use anchorBalance instead when
 * the user knows the balance *now* rather than the opening.
 */
export async function setOpeningBalance(
	bankAccountId: string,
	openingAmount: number,
	userId: string
): Promise<void> {
	const earliest = await earliestRealDate(bankAccountId);
	await upsertOpeningBalance(bankAccountId, openingAmount, earliest ?? new Date(), userId);
	await refreshAccountDerived(bankAccountId);
}

/**
 * Insert or update the synthetic opening-balance transaction for an account.
 * There is at most one per account (identified by isOpeningBalance = true).
 *
 * On update, the row's date moves too (one day before `earliestDate`) — otherwise an opening
 * row created before a later, earlier-dated import would sit after the data it precedes.
 * Callers that change the amount should follow with refreshAccountDerived (anchorBalance does).
 */
export async function upsertOpeningBalance(
	bankAccountId: string,
	openingAmount: number,
	earliestDate: Date,
	userId: string
): Promise<void> {
	const openingDate = new Date(earliestDate);
	openingDate.setUTCDate(openingDate.getUTCDate() - 1);

	// The opening row is denominated in the account's own currency (a SEK account's opening
	// balance is SEK), so EUR-normalised sums never read foreign units as EUR.
	const account = await db.query.bankAccounts.findFirst({
		where: eq(bankAccounts.id, bankAccountId),
		columns: { currency: true }
	});
	const currency = account?.currency ?? PRIMARY_CURRENCY;

	// Check for an existing opening balance row
	const existing = await db.query.transactions.findFirst({
		where: (t, { and, eq }) =>
			and(eq(t.bankAccountId, bankAccountId), eq(t.isOpeningBalance, true)),
		columns: { id: true }
	});

	if (existing) {
		await db
			.update(transactions)
			.set({
				amount: openingAmount.toFixed(4),
				currency,
				accountingDate: openingDate,
				updatedAt: new Date()
			})
			.where(eq(transactions.id, existing.id));
	} else {
		await db.insert(transactions).values({
			bankAccountId,
			accountingDate: openingDate,
			amount: openingAmount.toFixed(4),
			currency,
			description: 'Opening balance',
			notes:
				'This represents the opening status of the bank account in order to reconcile the balance with the ledger.',
			category: 'balance_adjustment',
			isOpeningBalance: true,
			payerUserId: userId,
			status: 'posted',
			syncSource: 'csv_upload'
		});
	}
}

/**
 * Recompute and store the current balance for an account by summing all transactions.
 */
export async function refreshCurrentBalance(bankAccountId: string): Promise<void> {
	// Sum posted transactions only — pending and reverted rows don't affect the real balance,
	// so Clair's current balance matches the bank app's balance.
	const [{ sum }] = await db
		.select({ sum: sql<string>`COALESCE(SUM(amount), 0)` })
		.from(transactions)
		.where(and(eq(transactions.bankAccountId, bankAccountId), eq(transactions.status, 'posted')));

	await db
		.update(bankAccounts)
		.set({ currentBalance: sum })
		.where(eq(bankAccounts.id, bankAccountId));
}

/**
 * Recompute everything derived from an account's rows: the stored current balance and,
 * on a foreign-currency account, the EUR valuation of every row. Call after any change
 * that adds, removes, or moves a row's amount/date (manual cash edits, deletions) — the
 * FX valuation is order-dependent, so a single changed row can re-value later ones.
 */
export async function refreshAccountDerived(bankAccountId: string): Promise<void> {
	await refreshCurrentBalance(bankAccountId);
	const account = await db.query.bankAccounts.findFirst({
		where: eq(bankAccounts.id, bankAccountId),
		columns: { currency: true }
	});
	if (account && account.currency !== PRIMARY_CURRENCY) {
		await propagateRateToAccount(bankAccountId);
	}
}

export interface EurBalance {
	/** EUR value of the account's posted rows (cost basis on foreign accounts). */
	balanceEur: number;
	/** True when some posted foreign row has no EUR value yet, so `balanceEur` is incomplete. */
	eurPartial: boolean;
}

/**
 * EUR-normalised balance per account: EUR rows count at face value, foreign rows at their
 * stored `amountEur`. Same posted-only rule as `refreshCurrentBalance`, so for EUR accounts
 * it equals `currentBalance`.
 */
export async function getEurBalances(accountIds: string[]): Promise<Map<string, EurBalance>> {
	const result = new Map<string, EurBalance>();
	if (accountIds.length === 0) return result;

	const rows = await db
		.select({
			bankAccountId: transactions.bankAccountId,
			balanceEur: eurSumSql,
			unresolved: sql<number>`COUNT(*) FILTER (WHERE ${transactions.currency} <> ${PRIMARY_CURRENCY} AND ${transactions.amountEur} IS NULL AND ${transactions.amount}::numeric <> 0)::int`
		})
		.from(transactions)
		.where(and(inArray(transactions.bankAccountId, accountIds), eq(transactions.status, 'posted')))
		.groupBy(transactions.bankAccountId);

	for (const r of rows) {
		result.set(r.bankAccountId, {
			balanceEur: parseFloat(r.balanceEur ?? '0') || 0,
			eurPartial: r.unresolved > 0
		});
	}
	return result;
}

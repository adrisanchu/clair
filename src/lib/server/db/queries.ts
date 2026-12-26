import {
	and,
	asc,
	desc,
	eq,
	gte,
	ilike,
	inArray,
	isNotNull,
	isNull,
	lte,
	ne,
	or,
	sql
} from 'drizzle-orm';
import { addDays, subDays } from 'date-fns';
import { db } from './index.js';
import {
	transactions,
	transactionSecurities,
	bankAccounts,
	currencyConversions,
	csvUploads
} from './schema.js';
import { movementDate } from '$lib/datetime.js';
import { PRIMARY_CURRENCY, parseCurrencyFromDescription } from '$lib/currencies.js';
import { TRANSFER_MATCH_WINDOW_DAYS } from '$lib/constants/transfers.js';
import { scoreTransferCandidates } from '$lib/server/transfer-detector.js';
import { movementGap } from '$lib/server/transfer-matcher.js';
import type { CategoryKind } from '$lib/constants/categories.js';
import type { SecurityEvent } from '$lib/constants/securities.js';

export const TX_PAGE_SIZE = 25;

/**
 * Reporting predicate that drops "movements between your own accounts" — both
 * same-currency transfers (`isTransfer`) and cross-currency conversion legs
 * (`conversionCounterpartId`). Neither is real income or spend. Excluding
 * conversions on their own (rather than relying on the overloaded `isTransfer`
 * flag) is what keeps a conversion leg out of the totals even when it carries no
 * transfer flag. Spread into an `and(...)` alongside the query's other clauses.
 */
const excludeMovements = [
	eq(transactions.isTransfer, false),
	isNull(transactions.conversionCounterpartId)
];

/**
 * Candidate predicate for AI tagging — rows with no category from any source (user,
 * bank file, or a previous AI guess), excluding movements and opening balances, which
 * aren't real spend/income and shouldn't be categorised. `freshOnly` narrows to rows
 * the AI has never answered for (see `aiTagAttemptedAt`). Shared by upload tagging,
 * in-app re-tagging, the untagged counts and the "Untagged" filter tab.
 */
export function untaggedWhere({ freshOnly }: { freshOnly: boolean }) {
	return [
		isNull(transactions.categoryOverride),
		isNull(transactions.category),
		isNull(transactions.categoryAI),
		...excludeMovements,
		eq(transactions.isOpeningBalance, false),
		...(freshOnly ? [isNull(transactions.aiTagAttemptedAt)] : [])
	];
}

// ---------------------------------------------------------------------------
// Rolling balance query
// ---------------------------------------------------------------------------

export type Granularity = 'week' | 'month' | 'quarter';

export interface BalancePoint {
	bucket: string; // ISO date string — start of the period bucket
	netChange: number;
	cumulativeBalance: number;
}

export interface RollingBalanceResult {
	points: BalancePoint[];
	windowStart: string; // ISO string — serialisable across SSR boundary
	windowEnd: string;
}

export async function queryRollingBalance(
	accessibleIds: string[],
	granularity: Granularity = 'month'
): Promise<RollingBalanceResult> {
	const now = new Date();
	const windowEnd = now.toISOString();

	const threeMonthsAgo = new Date(now);
	threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);

	// Find the earliest posted non-movement (non-transfer, non-conversion) non-opening-balance tx
	const [earliest] = await db
		.select({ minDate: sql<string>`MIN(${transactions.accountingDate})::text` })
		.from(transactions)
		.where(
			and(
				inArray(transactions.bankAccountId, accessibleIds),
				...excludeMovements,
				eq(transactions.isOpeningBalance, false),
				eq(transactions.status, 'posted')
			)
		);

	if (!earliest?.minDate) {
		return { points: [], windowStart: threeMonthsAgo.toISOString(), windowEnd };
	}

	const earliestDate = new Date(earliest.minDate);
	const windowStart = earliestDate < threeMonthsAgo ? threeMonthsAgo : earliestDate;

	// safe — granularity is a validated union type, never user-controlled input
	const unit = sql.raw(`'${granularity}'`);
	const bucketExpr = sql<string>`DATE_TRUNC(${unit}, ${transactions.accountingDate}::timestamp)::date::text`;

	const buckets = await db
		.select({
			bucket: bucketExpr,
			netChange: eurSumSql
		})
		.from(transactions)
		.where(
			and(
				inArray(transactions.bankAccountId, accessibleIds),
				...excludeMovements,
				eq(transactions.isOpeningBalance, false),
				eq(transactions.status, 'posted'),
				gte(transactions.accountingDate, windowStart)
			)
		)
		.groupBy(bucketExpr)
		.orderBy(bucketExpr);

	// Compute running cumulative sum in JS — dataset is tiny (≤52 weekly buckets)
	let running = 0;
	const points: BalancePoint[] = buckets.map((b) => {
		running += parseFloat(b.netChange ?? '0');
		return {
			bucket: b.bucket,
			netChange: parseFloat(b.netChange ?? '0'),
			cumulativeBalance: running
		};
	});

	return { points, windowStart: windowStart.toISOString(), windowEnd };
}

// ---------------------------------------------------------------------------
// Insights: category / cost-group breakdown aggregations (gh #60)
// ---------------------------------------------------------------------------

/** Effective category label: COALESCE(override, raw bank value, AI guess). */
const effectiveCategorySql = sql<
	string | null
>`COALESCE(${transactions.categoryOverride}, ${transactions.category}, ${transactions.categoryAI})`;

/**
 * Effective reporting kind of a transaction's effective category — the SQL twin of
 * `effectiveKind()` ($lib/constants/categories): own kind ?? parent's kind ?? 'expense'.
 * The category is looked up by label within the row's account's workspace (labels are
 * unique per workspace); a label with no category row, or no category, counts as expense.
 */
export const effectiveKindSql = sql<CategoryKind>`COALESCE((
	SELECT COALESCE(c.kind, p.kind)
	FROM "core"."categories" c
	JOIN "core"."bank_accounts" ba ON ba.workspace_id = c.workspace_id
	LEFT JOIN "core"."categories" p ON p.id = c.parent_id
	WHERE ba.id = ${transactions.bankAccountId}
	  AND c.name = ${effectiveCategorySql}
), 'expense')`;

/** EUR-normalised signed sum: use `amount` when already EUR, else the converted `amountEur`. */
export const eurSumSql = sql<string>`SUM(CASE WHEN ${transactions.currency} = ${PRIMARY_CURRENCY} THEN ${transactions.amount}::numeric ELSE ${transactions.amountEur}::numeric END)`;

export interface InsightsWindow {
	start?: Date;
	end?: Date;
}

/**
 * Whose view a report takes. `household`: every accessible account at face value (the workspace's
 * money). `me`: each row weighted by the user's share of it (joint accounts, per-transaction
 * shares), so a partner's account that is merely visible counts for nothing.
 */
export type Lens = { kind: 'household' } | { kind: 'me'; userId: string };
export const HOUSEHOLD: Lens = { kind: 'household' };

/**
 * A user's share of the current `transactions` row — the SQL twin of `effectiveShare()` in
 * $lib/shares.ts: the transaction's own shares (that user's, else 0), else the account's members
 * (explicit share, or 1/n), a non-member 0, else 100% the owner's when the account has no members.
 */
export function effectiveShareSql(userId: string) {
	return sql<string>`(CASE
		WHEN EXISTS (SELECT 1 FROM "core"."transaction_shares" ts WHERE ts.transaction_id = ${transactions.id})
			THEN COALESCE((SELECT ts.share FROM "core"."transaction_shares" ts
			               WHERE ts.transaction_id = ${transactions.id} AND ts.user_id = ${userId}), 0)
		WHEN EXISTS (SELECT 1 FROM "core"."bank_account_members" m WHERE m.bank_account_id = ${transactions.bankAccountId})
			THEN COALESCE((SELECT COALESCE(m.share, 1.0 / (SELECT count(*) FROM "core"."bank_account_members" m2
			                                              WHERE m2.bank_account_id = m.bank_account_id))
			               FROM "core"."bank_account_members" m
			               WHERE m.bank_account_id = ${transactions.bankAccountId} AND m.user_id = ${userId}), 0)
		WHEN (SELECT ba.owner_user_id FROM "core"."bank_accounts" ba WHERE ba.id = ${transactions.bankAccountId}) = ${userId}
			THEN 1
		ELSE 0
	END)::numeric`;
}

/** A row's EUR value at face value: `amount` when already EUR, else the converted `amountEur`. */
const rowEurSql = sql<string>`(CASE WHEN ${transactions.currency} = ${PRIMARY_CURRENCY} THEN ${transactions.amount}::numeric ELSE ${transactions.amountEur}::numeric END)`;

/**
 * EUR the current row gains or loses through transaction links — the SQL twin of `netEur()` in
 * $lib/links.ts: + every allocation it received as an outflow (valued at the paying row's own EUR
 * rate), − every allocation it gave as an inflow. 0 for a row without links.
 */
export const linkNettingSql = sql<string>`(
	COALESCE((
		SELECT SUM(COALESCE(l.amount, f.amount) *
		           CASE WHEN f.currency = ${PRIMARY_CURRENCY} THEN 1 ELSE f.amount_eur / NULLIF(f.amount, 0) END)
		FROM "core"."transaction_links" l
		JOIN "core"."transactions" f ON f.id = l.from_tx_id
		WHERE l.to_tx_id = ${transactions.id}
	), 0)
	- COALESCE((
		SELECT SUM(COALESCE(l.amount, ${transactions.amount}::numeric))
		FROM "core"."transaction_links" l
		WHERE l.from_tx_id = ${transactions.id}
	), 0) * CASE WHEN ${transactions.currency} = ${PRIMARY_CURRENCY} THEN 1
	             ELSE ${transactions.amountEur}::numeric / NULLIF(${transactions.amount}::numeric, 0) END
)`;

/**
 * The EUR value a report counts for the current row under a lens: its face value, netted by its
 * transaction links (an expense paid back counts at what it really cost), then weighted by the
 * user's share in the Me lens. One place for every spending and income aggregation, so the views
 * can't disagree. Balances never use it: they read `amount`.
 */
export function reportedEurSql(lens: Lens = HOUSEHOLD) {
	const net = sql<string>`(${rowEurSql} + ${linkNettingSql})`;
	return lens.kind === 'me' ? sql<string>`(${net} * ${effectiveShareSql(lens.userId)})` : net;
}

/** Signed EUR sum of `reportedEurSql` over the grouped rows. */
function reportedSumSql(lens: Lens = HOUSEHOLD) {
	return sql<string>`SUM(${reportedEurSql(lens)})`;
}

/**
 * Standard reporting predicate shared by every insights aggregation: only posted,
 * non-transfer, non-opening-balance rows on accessible accounts, within the window.
 */
function insightsFilters(
	accessibleIds: string[],
	window: InsightsWindow = {},
	lens: Lens = HOUSEHOLD
) {
	const clauses = [
		inArray(transactions.bankAccountId, accessibleIds),
		...excludeMovements,
		eq(transactions.isOpeningBalance, false),
		eq(transactions.status, 'posted')
	];
	// Rows that are none of the user's money drop out rather than counting as 0.
	if (lens.kind === 'me') clauses.push(sql`${effectiveShareSql(lens.userId)} > 0`);
	if (window.start) clauses.push(gte(transactions.accountingDate, window.start));
	if (window.end) clauses.push(lte(transactions.accountingDate, window.end));
	return and(...clauses);
}

/** One effective-category (or cost-group) bucket with its net EUR sum (signed). */
export interface BreakdownSum {
	label: string | null;
	net: number; // negative = net spend, positive = net inflow
}

/** One time-bucketed sum per label, for the multi-series timeline. */
export interface BreakdownTimeSum {
	bucket: string; // ISO date — start of the period bucket
	label: string | null;
	net: number;
}

/**
 * Net EUR per effective category over a window, optionally restricted to one cost group.
 * Raw sums only — parent rollup, income exclusion and sign flip happen in `$lib/insights.ts`
 * so the same rows feed both the donut and the cost-group detail list.
 */
/**
 * Net EUR moved into investments per account: −(signed sum) of posted, non-movement,
 * non-opening rows whose effective kind is `investment` (purchases − sales, i.e. cost
 * basis). Accounts with no such rows are absent from the map.
 */
export async function queryNetInvested(accountIds: string[]): Promise<Map<string, number>> {
	if (accountIds.length === 0) return new Map();
	const rows = await db
		.select({ bankAccountId: transactions.bankAccountId, net: eurSumSql })
		.from(transactions)
		.where(
			and(
				inArray(transactions.bankAccountId, accountIds),
				...excludeMovements,
				eq(transactions.isOpeningBalance, false),
				eq(transactions.status, 'posted'),
				sql`${effectiveKindSql} = 'investment'`
			)
		)
		.groupBy(transactions.bankAccountId);
	return new Map(rows.map((r) => [r.bankAccountId, -parseFloat(r.net ?? '0')]));
}

export async function queryCategoryBreakdown(
	accessibleIds: string[],
	opts: InsightsWindow & { costGroup?: string; lens?: Lens } = {}
): Promise<BreakdownSum[]> {
	if (accessibleIds.length === 0) return [];
	const filters = insightsFilters(accessibleIds, opts, opts.lens);
	const where = opts.costGroup ? and(filters, eq(transactions.costGroup, opts.costGroup)) : filters;

	const rows = await db
		.select({ label: effectiveCategorySql, net: reportedSumSql(opts.lens) })
		.from(transactions)
		.where(where)
		.groupBy(effectiveCategorySql);

	return rows.map((r) => ({ label: r.label, net: parseFloat(r.net ?? '0') }));
}

/**
 * Net EUR per (period bucket, label) for the timeline chart. `dimension` selects the
 * grouping key: effective category or cost group. JS pivots these into per-series
 * point arrays and rolls categories up to their top-level parent.
 */
export async function queryBreakdownTimeSeries(
	accessibleIds: string[],
	dimension: 'category' | 'costGroup',
	granularity: Granularity = 'month',
	window: InsightsWindow = {},
	lens: Lens = HOUSEHOLD
): Promise<BreakdownTimeSum[]> {
	if (accessibleIds.length === 0) return [];

	// safe — granularity is a validated union type, never user-controlled input
	const unit = sql.raw(`'${granularity}'`);
	const bucketExpr = sql<string>`DATE_TRUNC(${unit}, ${transactions.accountingDate}::timestamp)::date::text`;
	const labelExpr = dimension === 'costGroup' ? transactions.costGroup : effectiveCategorySql;

	const rows = await db
		.select({ bucket: bucketExpr, label: labelExpr, net: reportedSumSql(lens) })
		.from(transactions)
		.where(insightsFilters(accessibleIds, window, lens))
		.groupBy(bucketExpr, labelExpr)
		.orderBy(bucketExpr);

	return rows.map((r) => ({ bucket: r.bucket, label: r.label, net: parseFloat(r.net ?? '0') }));
}

export const TX_FILTERS = [
	'all',
	'expenses',
	'income',
	'investments',
	'transfers',
	'review',
	'untagged'
] as const;
export type TxFilter = (typeof TX_FILTERS)[number];

/** Parse a `?filter=` value; anything unknown shows every row. */
export function parseTxFilter(value: string | null): TxFilter {
	return (TX_FILTERS as readonly string[]).includes(value ?? '') ? (value as TxFilter) : 'all';
}

/**
 * Rows of one reporting kind, as the Income / Investments tabs list them: posted, not a
 * movement (transfer or conversion leg) and not the opening balance. Either sign, so a
 * dividend reversal sits next to its dividend and a fund sale next to its purchase.
 * One fragment for both the tab's rows and its count, so they can't drift apart.
 */
function kindRowsSql(kind: 'income' | 'investment') {
	return sql`(${effectiveKindSql} = ${sql.raw(`'${kind}'`)} AND NOT ${transactions.isTransfer} AND ${transactions.conversionCounterpartId} IS NULL AND NOT ${transactions.isOpeningBalance} AND ${transactions.status} = 'posted')`;
}

/** Restrict the ledger to the rows a single CSV upload inserted / updated / duplicated. */
export type UploadOutcomeFilter = 'inserted' | 'updated' | 'duplicate';

export interface TxQueryParams {
	accessibleIds: string[];
	q?: string;
	/** Restrict to these bank accounts (still intersected with accessibleIds). Empty = all. */
	accountIds?: string[];
	/** Effective-category labels to match. Callers expand parents to their children. Empty = all. */
	categories?: string[];
	/** Cost-group labels to match. Empty = all. */
	costGroups?: string[];
	filter?: TxFilter;
	page?: number;
	uploadId?: string;
	uploadOutcome?: UploadOutcomeFilter;
}

/** The asset side of a broker transaction. On a dividend, `shares` is the quantity held. */
export interface TxSecurity {
	eventType: SecurityEvent;
	isin: string | null;
	name: string;
	assetClass: string | null;
	shares: number | null;
	price: number | null; // execution price per share, not a market value
}

export interface TxRow {
	id: string;
	accountingDate: Date;
	description: string;
	amount: number; // net (gross − fee − tax)
	fee: number; // fee portion, non-negative, in `currency`
	tax: number; // tax withheld, in `currency`; negative = refund
	security: TxSecurity | null; // what a broker row bought, sold or paid out
	currency: string;
	amountEur: number | null;
	exchangeRate: number | null;
	conversionId: string | null;
	/** True when this row is an actual leg of a currency conversion (EUR or foreign side).
	 * Authoritative — unlike `conversionId`, which on foreign rows only marks the rate source. */
	isConversionLeg: boolean;
	/** The other leg of its currency conversion (set on both legs), else null. */
	conversionCounterpartId: string | null;
	status: 'pending' | 'posted' | 'review' | 'reverted';
	isTransfer: boolean;
	transferCounterpartId: string | null;
	isFxCandidate: boolean;
	isOpeningBalance: boolean;
	notes: string | null;
	category: string | null; // raw bank-file value
	categoryAI: string | null; // AI guess
	categoryConfidence: number | null; // AI's confidence in categoryAI (0–1)
	/** The AI has answered for this row (tagged, or skipped as low-confidence). */
	aiTagAttempted: boolean;
	categoryOverride: string | null; // human decision
	costGroup: string | null; // cross-cutting cost bucket label
	bankAccountId: string;
	accountName: string | null;
	bankProfileId: string | null;
	/** 'cash' accounts allow editing description/amount/date + delete (issue #68). */
	accountType: 'bank' | 'cash';
	/** Transaction links (paybacks/refunds) touching this row; null when it has none. */
	link: TxLinkSummary | null;
}

export interface TxLinkSummary {
	/** The rows on the other side of its links. */
	linkedIds: string[];
	/** What the row counts for in reports after netting (household EUR, same as Insights). */
	netEur: number;
	/** Share settled, 0–1: of an expense, how much came back; of a payback, how much is used. */
	share: number;
}

export interface TxQueryResult {
	rows: TxRow[];
	total: number;
	counts: Record<TxFilter, number>;
	page: number;
	limit: number;
}

// ---------------------------------------------------------------------------
// Export query (no pagination) — round-trip-safe subset for CSV download
// ---------------------------------------------------------------------------

export interface ExportTxRow {
	id: string; // internal transaction id — emitted as the optional Id column for exact round-trip
	accountingDate: Date;
	amount: number;
	description: string;
	currency: string;
	accountName: string | null;
	category: string | null; // raw bank-file value
	categoryAI: string | null; // AI guess
	categoryOverride: string | null; // human decision (takes precedence on export)
	costGroup: string | null; // cross-cutting cost bucket label — emitted as the Cost Group column
	isTransfer: boolean; // transfer facet — emitted as the Type column, orthogonal to category
	notes: string | null;
	city: string | null;
	/** What the row counts for in reports after its links (EUR), only when it has links. */
	netEur: number | null;
}

/**
 * Fetch every accessible transaction for CSV export.
 *
 * No pagination. Ordered accountingDate ASC then originalOrder ASC so a re-import
 * lands rows in their original file sequence. Opening-balance rows are synthetic
 * and excluded — they are not real transactions and would re-import oddly.
 *
 * @param accessibleIds account IDs the user may view (from getFullAccessAccountIds)
 * @param accountIds optional subset to export; ignored entries outside accessibleIds
 */
export async function queryTransactionsForExport(
	accessibleIds: string[],
	accountIds?: string[]
): Promise<ExportTxRow[]> {
	if (accessibleIds.length === 0) return [];

	// Intersect the requested subset with what the user is actually allowed to see.
	const requested = accountIds?.length
		? accountIds.filter((id) => accessibleIds.includes(id))
		: accessibleIds;
	if (requested.length === 0) return [];

	const rows = await db
		.select({
			id: transactions.id,
			accountingDate: transactions.accountingDate,
			amount: transactions.amount,
			description: transactions.description,
			currency: transactions.currency,
			accountName: bankAccounts.displayName,
			category: transactions.category,
			categoryAI: transactions.categoryAI,
			categoryOverride: transactions.categoryOverride,
			costGroup: transactions.costGroup,
			isTransfer: transactions.isTransfer,
			notes: transactions.notes,
			city: transactions.city,
			// Household value: an export is the data itself, not one member's view of it.
			netEur: sql<string | null>`CASE WHEN EXISTS (
				SELECT 1 FROM "core"."transaction_links" l
				WHERE l.from_tx_id = ${transactions.id} OR l.to_tx_id = ${transactions.id}
			) THEN ${reportedEurSql(HOUSEHOLD)} END`
		})
		.from(transactions)
		.leftJoin(bankAccounts, eq(transactions.bankAccountId, bankAccounts.id))
		.where(
			and(inArray(transactions.bankAccountId, requested), eq(transactions.isOpeningBalance, false))
		)
		.orderBy(asc(transactions.accountingDate), asc(transactions.originalOrder));

	return rows.map((r) => ({
		...r,
		amount: parseFloat(r.amount as string),
		netEur: r.netEur === null ? null : parseFloat(r.netEur)
	}));
}

export async function queryTransactions(params: TxQueryParams): Promise<TxQueryResult> {
	const { accessibleIds, q = '', filter = 'all', page = 1 } = params;
	const { accountIds = [], categories = [], costGroups = [] } = params;
	const { uploadId, uploadOutcome } = params;
	const limit = TX_PAGE_SIZE;
	const offset = (page - 1) * limit;

	if (accessibleIds.length === 0) {
		return {
			rows: [],
			total: 0,
			counts: {
				all: 0,
				expenses: 0,
				income: 0,
				investments: 0,
				transfers: 0,
				review: 0,
				untagged: 0
			},
			page: 1,
			limit
		};
	}

	// Optional deep-link: restrict the ledger to the rows a single upload touched.
	// Inserted rows carry csvUploadId directly; updated/duplicate rows belong to
	// prior uploads and are looked up from the upload's stored `outcome` payload.
	let uploadCondition: ReturnType<typeof and> | undefined;
	if (uploadId && uploadOutcome) {
		if (uploadOutcome === 'inserted') {
			uploadCondition = and(eq(transactions.csvUploadId, uploadId));
		} else {
			const upload = await db.query.csvUploads.findFirst({
				where: eq(csvUploads.id, uploadId),
				columns: { outcome: true }
			});
			const ids =
				uploadOutcome === 'updated'
					? (upload?.outcome?.updatedIds.map((u) => u.id) ?? [])
					: (upload?.outcome?.duplicateIds ?? []);
			// No matching ids → force an empty result rather than an unfiltered one.
			uploadCondition = ids.length > 0 ? inArray(transactions.id, ids) : sql`false`;
		}
	}

	const baseWhere = and(inArray(transactions.bankAccountId, accessibleIds), uploadCondition);

	// Same rule the AI tagger uses to pick candidates (no category, not a movement/opening row).
	const untaggedCondition = and(...untaggedWhere({ freshOnly: false }));

	// Opening balance is only visible in the 'all' tab.
	// For 'expenses' we must explicitly exclude it (it could have a negative amount).
	// For 'transfers', 'review' and 'untagged' it is naturally excluded by those conditions.
	// 'expenses' also drops income/investment-kind rows (e.g. a fund purchase is money moved
	// into an asset, not spending).
	const filterCondition =
		filter === 'expenses'
			? and(
					sql`${transactions.amount}::numeric < 0`,
					sql`${effectiveKindSql} = 'expense'`,
					...excludeMovements,
					eq(transactions.isOpeningBalance, false),
					eq(transactions.status, 'posted')
				)
			: filter === 'income'
				? kindRowsSql('income')
				: filter === 'investments'
					? kindRowsSql('investment')
					: filter === 'transfers'
						? eq(transactions.isTransfer, true)
						: filter === 'review'
							? eq(transactions.status, 'review')
							: filter === 'untagged'
								? untaggedCondition
								: undefined;

	const pattern = `%${q.trim()}%`;
	const searchCondition = q.trim()
		? or(ilike(transactions.description, pattern), ilike(transactions.notes, pattern))
		: undefined;
	const accountCondition =
		accountIds.length > 0 ? inArray(transactions.bankAccountId, accountIds) : undefined;
	const categoryCondition =
		categories.length > 0 ? inArray(effectiveCategorySql, categories) : undefined;
	const costGroupCondition =
		costGroups.length > 0 ? inArray(transactions.costGroup, costGroups) : undefined;
	const facetConditions = and(
		searchCondition,
		accountCondition,
		categoryCondition,
		costGroupCondition
	);

	const fullWhere = and(baseWhere, filterCondition, facetConditions);
	const countWhere = and(baseWhere, facetConditions);

	const [rows, countsResult] = await Promise.all([
		db
			.select({
				id: transactions.id,
				accountingDate: transactions.accountingDate,
				description: transactions.description,
				amount: transactions.amount,
				fee: transactions.fee,
				tax: transactions.tax,
				security: {
					eventType: transactionSecurities.eventType,
					isin: transactionSecurities.isin,
					name: transactionSecurities.name,
					assetClass: transactionSecurities.assetClass,
					shares: transactionSecurities.shares,
					price: transactionSecurities.price
				},
				currency: transactions.currency,
				amountEur: transactions.amountEur,
				exchangeRate: transactions.exchangeRate,
				conversionId: transactions.conversionId,
				// Authoritative conversion-leg signal: the symmetric self-link, set on both legs.
				isConversionLeg: sql<boolean>`${transactions.conversionCounterpartId} IS NOT NULL`,
				conversionCounterpartId: transactions.conversionCounterpartId,
				status: transactions.status,
				isTransfer: transactions.isTransfer,
				transferCounterpartId: transactions.transferCounterpartId,
				isFxCandidate: transactions.isFxCandidate,
				isOpeningBalance: transactions.isOpeningBalance,
				notes: transactions.notes,
				category: transactions.category,
				categoryAI: transactions.categoryAI,
				categoryConfidence: transactions.categoryConfidence,
				aiTagAttempted: sql<boolean>`${transactions.aiTagAttemptedAt} IS NOT NULL`,
				categoryOverride: transactions.categoryOverride,
				costGroup: transactions.costGroup,
				bankAccountId: transactions.bankAccountId,
				accountName: bankAccounts.displayName,
				bankProfileId: bankAccounts.bankProfileId,
				accountType: bankAccounts.accountType,
				// Transaction links: the other side's ids, and the netted value (null without links).
				linkedIds: sql<string[] | null>`(
					SELECT array_agg(CASE WHEN l.from_tx_id = ${transactions.id} THEN l.to_tx_id ELSE l.from_tx_id END)
					FROM "core"."transaction_links" l
					WHERE l.from_tx_id = ${transactions.id} OR l.to_tx_id = ${transactions.id}
				)`,
				linkNetEur: sql<string | null>`CASE WHEN EXISTS (
					SELECT 1 FROM "core"."transaction_links" l
					WHERE l.from_tx_id = ${transactions.id} OR l.to_tx_id = ${transactions.id}
				) THEN ${reportedEurSql(HOUSEHOLD)} END`
			})
			.from(transactions)
			.leftJoin(bankAccounts, eq(transactions.bankAccountId, bankAccounts.id))
			.leftJoin(transactionSecurities, eq(transactionSecurities.transactionId, transactions.id))
			.where(fullWhere)
			.orderBy(desc(transactions.accountingDate), desc(transactions.createdAt))
			.limit(limit)
			.offset(offset),

		db
			.select({
				// Tab badge counts never include the opening balance row
				all: sql<number>`COUNT(*) FILTER (WHERE NOT ${transactions.isOpeningBalance})::int`,
				allWithOpening: sql<number>`COUNT(*)::int`,
				// Same rule as the 'expenses' filter above (incl. the expense-kind check).
				expenses: sql<number>`COUNT(*) FILTER (WHERE ${transactions.amount}::numeric < 0 AND ${effectiveKindSql} = 'expense' AND NOT ${transactions.isTransfer} AND ${transactions.conversionCounterpartId} IS NULL AND NOT ${transactions.isOpeningBalance} AND ${transactions.status} = 'posted')::int`,
				income: sql<number>`COUNT(*) FILTER (WHERE ${kindRowsSql('income')})::int`,
				investments: sql<number>`COUNT(*) FILTER (WHERE ${kindRowsSql('investment')})::int`,
				transfers: sql<number>`COUNT(*) FILTER (WHERE ${transactions.isTransfer})::int`,
				review: sql<number>`COUNT(*) FILTER (WHERE ${transactions.status} = 'review')::int`,
				untagged: sql<number>`COUNT(*) FILTER (WHERE ${untaggedCondition})::int`
			})
			.from(transactions)
			.where(countWhere)
	]);

	const counts = {
		all: countsResult[0]?.all ?? 0,
		expenses: countsResult[0]?.expenses ?? 0,
		income: countsResult[0]?.income ?? 0,
		investments: countsResult[0]?.investments ?? 0,
		transfers: countsResult[0]?.transfers ?? 0,
		review: countsResult[0]?.review ?? 0,
		untagged: countsResult[0]?.untagged ?? 0
	};

	// For 'all', use allWithOpening so pagination math is accurate when the
	// opening balance row is visible in the table.
	const total = filter === 'all' ? (countsResult[0]?.allWithOpening ?? 0) : counts[filter];

	return {
		rows: rows.map(({ linkedIds, linkNetEur, ...r }) => ({
			...r,
			link: linkSummary(r.currency, r.amount, r.amountEur, linkedIds, linkNetEur),
			amount: parseFloat(r.amount as string),
			fee: parseFloat(r.fee as string),
			tax: parseFloat(r.tax as string),
			security: r.security && {
				...r.security,
				shares: r.security.shares != null ? parseFloat(r.security.shares) : null,
				price: r.security.price != null ? parseFloat(r.security.price) : null
			},
			amountEur:
				r.currency === PRIMARY_CURRENCY
					? parseFloat(r.amount as string)
					: r.amountEur != null
						? parseFloat(r.amountEur as string)
						: null,
			exchangeRate: r.exchangeRate != null ? parseFloat(r.exchangeRate as string) : null,
			categoryConfidence:
				r.categoryConfidence != null ? parseFloat(r.categoryConfidence as string) : null,
			status: r.status as 'pending' | 'posted' | 'review' | 'reverted',
			isOpeningBalance: r.isOpeningBalance ?? false,
			accountType: r.accountType ?? 'bank'
		})),
		total,
		counts,
		page,
		limit
	};
}

/** Builds a row's link summary from the query's raw columns; null when it has no links. */
function linkSummary(
	currency: string,
	amount: string,
	amountEur: string | null,
	linkedIds: string[] | null,
	linkNetEur: string | null
): TxLinkSummary | null {
	if (!linkedIds?.length || linkNetEur === null) return null;
	const eur = currency === PRIMARY_CURRENCY ? parseFloat(amount) : parseFloat(amountEur ?? 'NaN');
	const netEur = parseFloat(linkNetEur);
	// Expense: received / cost. Payback: given / amount. Both are |eur − net| / |eur|.
	const share =
		Number.isFinite(eur) && eur !== 0 ? Math.min(1, Math.abs(eur - netEur) / Math.abs(eur)) : 0;
	return { linkedIds, netEur, share };
}

// ---------------------------------------------------------------------------
// Transfer / conversion pairs — for the /transfers visualizer and reconciliation
// ---------------------------------------------------------------------------

/**
 * One leg of a related pair (a transfer counterpart or a conversion leg).
 * `amountEur` is normalised the same way the ledger does: EUR rows report their
 * own amount, foreign rows report the stored `amountEur` (may be null).
 */
export interface TxLeg {
	id: string;
	description: string;
	accountingDate: Date;
	valueDate: Date | null;
	notes: string | null;
	amount: number;
	currency: string;
	amountEur: number | null;
	bankAccountId: string;
	accountName: string | null;
}

/**
 * A settled relationship. `out` is the money-out leg (negative), `in` the
 * money-in leg (positive), regardless of how the underlying record is oriented.
 */
export interface TransferPair {
	kind: 'transfer' | 'conversion';
	conversionId: string | null;
	exchangeRate: number | null; // foreign-per-EUR, conversions only
	confidence: 'auto' | 'confirmed' | 'manual' | null;
	out: TxLeg;
	in: TxLeg;
}

/**
 * An unsettled transfer / FX candidate. `candidateCount` is how many plausible
 * counterparts exist in other accessible accounts: > 0 means reconcilable ("needs
 * attention"), 0 means an external transfer with no in-app match ("unmatched").
 * `kind` distinguishes a same-currency transfer from a cross-currency FX candidate.
 */
/**
 * Advisor metadata for an unmatched conversion: what currency the missing counterpart leg
 * should be in, whether an account of that currency exists, and the date window it would sit in.
 * Drives the guidance line on the /transfers page. Only set for unmatched conversions.
 */
export interface OrphanAdvice {
	/** Currency the missing counterpart leg should be in; null when it can't be inferred. */
	expectedCurrency: string | null;
	/** Whether an accessible account already uses that currency. */
	hasAccount: boolean;
	/** ± window around the orphan's date where the counterpart would sit. */
	windowStart: Date;
	windowEnd: Date;
}

export interface OrphanTransfer {
	tx: TxLeg;
	kind: 'transfer' | 'conversion';
	candidateCount: number;
	/** Guidance for clearing an unmatched conversion (see OrphanAdvice). */
	advice?: OrphanAdvice;
}

export interface TransferPairsResult {
	settled: TransferPair[];
	orphans: OrphanTransfer[];
}

interface RawLeg {
	id: string;
	description: string;
	accountingDate: Date;
	valueDate: Date | null;
	notes: string | null;
	amount: string;
	currency: string;
	amountEur: string | null;
	accountCurrency: string;
	bankAccountId: string;
	accountName: string | null;
	isTransfer: boolean;
	transferCounterpartId: string | null;
	isFxCandidate: boolean;
	isOpeningBalance: boolean;
}

function toLeg(r: RawLeg): TxLeg {
	return {
		id: r.id,
		description: r.description,
		accountingDate: r.accountingDate as unknown as Date,
		valueDate: r.valueDate,
		notes: r.notes,
		amount: parseFloat(r.amount),
		currency: r.currency,
		amountEur:
			r.currency === PRIMARY_CURRENCY
				? parseFloat(r.amount)
				: r.amountEur != null
					? parseFloat(r.amountEur)
					: null,
		bankAccountId: r.bankAccountId,
		accountName: r.accountName
	};
}

/** Whole-day difference between two dates, ignoring time-of-day. */
function dayDiff(a: Date, b: Date): number {
	const ms = Math.abs(
		Date.UTC(a.getFullYear(), a.getMonth(), a.getDate()) -
			Date.UTC(b.getFullYear(), b.getMonth(), b.getDate())
	);
	return Math.round(ms / 86_400_000);
}

async function fetchAccessibleLegs(accessibleIds: string[]): Promise<RawLeg[]> {
	if (accessibleIds.length === 0) return [];
	return db
		.select({
			id: transactions.id,
			description: transactions.description,
			accountingDate: transactions.accountingDate,
			valueDate: transactions.valueDate,
			notes: transactions.notes,
			amount: transactions.amount,
			currency: transactions.currency,
			amountEur: transactions.amountEur,
			accountCurrency: bankAccounts.currency,
			bankAccountId: transactions.bankAccountId,
			accountName: bankAccounts.displayName,
			isTransfer: transactions.isTransfer,
			transferCounterpartId: transactions.transferCounterpartId,
			isFxCandidate: transactions.isFxCandidate,
			isOpeningBalance: transactions.isOpeningBalance
		})
		.from(transactions)
		.innerJoin(bankAccounts, eq(transactions.bankAccountId, bankAccounts.id))
		.where(
			and(
				inArray(transactions.bankAccountId, accessibleIds),
				eq(transactions.isOpeningBalance, false)
			)
		) as unknown as Promise<RawLeg[]>;
}

/**
 * Every unsettled transfer / FX candidate, each annotated with how many plausible
 * counterparts it has in a different accessible account (`candidateCount`). Those with
 * `candidateCount > 0` are reconcilable ("needs attention"); those with 0 are external
 * transfers with no in-app match ("unmatched"). Runs in memory (two-user scale).
 */
export async function computeOrphans(accessibleIds: string[]): Promise<OrphanTransfer[]> {
	if (accessibleIds.length === 0) return [];

	const [legs, convLegs] = await Promise.all([
		fetchAccessibleLegs(accessibleIds),
		db
			.select({
				fromTransactionId: currencyConversions.fromTransactionId,
				toTransactionId: currencyConversions.toTransactionId
			})
			.from(currencyConversions)
	]);

	const claimed = new Set<string>();
	for (const c of convLegs) {
		if (c.fromTransactionId) claimed.add(c.fromTransactionId);
		if (c.toTransactionId) claimed.add(c.toTransactionId);
	}

	const parsed = legs.map((r) => ({ raw: r, amount: parseFloat(r.amount) }));
	const orphans: OrphanTransfer[] = [];

	for (const { raw, amount } of parsed) {
		const isFxOrphan = raw.isFxCandidate && !claimed.has(raw.id);
		const isTransferOrphan = raw.isTransfer && raw.transferCounterpartId === null;
		if (!isFxOrphan && !isTransferOrphan) continue;

		const date = raw.accountingDate as unknown as Date;
		let candidateCount = 0;

		if (isFxOrphan) {
			// Cross-currency counterpart: opposite sign, opposite currency-class, ±3 days,
			// itself an unclaimed FX candidate in another account.
			const selfPrimary = raw.accountCurrency === PRIMARY_CURRENCY;
			candidateCount = parsed.filter(({ raw: c, amount: ca }) => {
				if (c.id === raw.id || c.bankAccountId === raw.bankAccountId) return false;
				if (!c.isFxCandidate || claimed.has(c.id)) return false;
				if (ca > 0 === amount > 0 || ca === 0 || amount === 0) return false;
				if ((c.accountCurrency === PRIMARY_CURRENCY) === selfPrimary) return false;
				return dayDiff(date, c.accountingDate as unknown as Date) <= 3;
			}).length;
		} else {
			// Same-currency transfer counterpart: mirror amount, opposite sign, ±3 days, unlinked.
			candidateCount = parsed.filter(({ raw: c, amount: ca }) => {
				if (c.id === raw.id || c.bankAccountId === raw.bankAccountId) return false;
				if (c.transferCounterpartId !== null) return false;
				if (c.currency !== raw.currency) return false;
				if (Math.abs(ca) !== Math.abs(amount) || ca > 0 === amount > 0) return false;
				return dayDiff(date, c.accountingDate as unknown as Date) <= 3;
			}).length;
		}

		orphans.push({ tx: toLeg(raw), kind: isFxOrphan ? 'conversion' : 'transfer', candidateCount });
	}

	// Most recent first.
	orphans.sort((a, b) => movementDate(b.tx).getTime() - movementDate(a.tx).getTime());
	return orphans;
}

/**
 * Only the reconcilable orphans (≥1 candidate). Powers the dashboard "needs your
 * attention" surface, which must never nag about un-matchable external transfers.
 */
export async function findActionableOrphans(accessibleIds: string[]): Promise<OrphanTransfer[]> {
	return (await computeOrphans(accessibleIds)).filter((o) => o.candidateCount > 0);
}

/**
 * Full dataset for the /transfers page: every settled pair (same-currency transfers
 * + cross-currency conversions) plus ALL unsettled orphans (each annotated with its
 * `candidateCount` so the page can split "needs attention" from "unmatched"). Genuine
 * pairs are read from `transfer_counterpart_id` and `currency_conversions.from/to_transaction_id`
 * — never from `transactions.conversion_id`, which is an overloaded rate-window tag.
 */
export async function queryTransferPairs(accessibleIds: string[]): Promise<TransferPairsResult> {
	if (accessibleIds.length === 0) return { settled: [], orphans: [] };

	const [legs, conversions, orphans, accountCurrencyRows] = await Promise.all([
		fetchAccessibleLegs(accessibleIds),
		db
			.select()
			.from(currencyConversions)
			.where(
				and(
					isNotNull(currencyConversions.fromTransactionId),
					isNotNull(currencyConversions.toTransactionId)
				)
			),
		computeOrphans(accessibleIds),
		db
			.select({ currency: bankAccounts.currency })
			.from(bankAccounts)
			.where(inArray(bankAccounts.id, accessibleIds))
	]);
	const accountCurrencies = new Set(accountCurrencyRows.map((r) => r.currency));

	const byId = new Map<string, RawLeg>(legs.map((l) => [l.id, l]));
	const orient = (a: TxLeg, b: TxLeg): { out: TxLeg; in: TxLeg } =>
		a.amount <= 0 ? { out: a, in: b } : { out: b, in: a };

	const settled: TransferPair[] = [];

	// Conversion pairs.
	for (const conv of conversions) {
		const from = conv.fromTransactionId ? byId.get(conv.fromTransactionId) : undefined;
		const to = conv.toTransactionId ? byId.get(conv.toTransactionId) : undefined;
		if (!from || !to) continue; // a leg outside the user's accessible accounts
		settled.push({
			kind: 'conversion',
			conversionId: conv.id,
			exchangeRate: parseFloat(conv.exchangeRate as unknown as string),
			confidence: conv.confidence as 'auto' | 'confirmed' | 'manual',
			...orient(toLeg(from), toLeg(to))
		});
	}

	// Same-currency transfer pairs (dedup the A↔B mirror by keeping id < counterpart).
	for (const leg of legs) {
		const cp = leg.transferCounterpartId;
		if (!cp || leg.id >= cp) continue;
		const counterpart = byId.get(cp);
		if (!counterpart) continue;
		settled.push({
			kind: 'transfer',
			conversionId: null,
			exchangeRate: null,
			confidence: null,
			...orient(toLeg(leg), toLeg(counterpart))
		});
	}

	settled.sort((a, b) => movementDate(b.out).getTime() - movementDate(a.out).getTime());

	// Annotate unmatched conversions with advice on what's missing (currency account or the
	// specific statement) so the /transfers page can guide the user to reconcile them.
	const advisedOrphans = orphans.map((o) => {
		if (o.kind !== 'conversion' || o.candidateCount > 0) return o;
		const isForeignLeg = o.tx.currency !== PRIMARY_CURRENCY;
		let expectedCurrency: string | null;
		if (isForeignLeg) {
			expectedCurrency = PRIMARY_CURRENCY; // counterpart of a foreign leg is the EUR leg
		} else {
			const parsed = parseCurrencyFromDescription(o.tx.description);
			expectedCurrency = parsed && parsed !== PRIMARY_CURRENCY ? parsed : null;
		}
		const d = o.tx.accountingDate;
		return {
			...o,
			advice: {
				expectedCurrency,
				hasAccount: expectedCurrency ? accountCurrencies.has(expectedCurrency) : false,
				windowStart: subDays(d, TRANSFER_MATCH_WINDOW_DAYS),
				windowEnd: addDays(d, TRANSFER_MATCH_WINDOW_DAYS)
			}
		};
	});

	return { settled, orphans: advisedOrphans };
}

export interface TransferCandidateItem extends TxLeg {
	crossCurrency: boolean;
	impliedRate: number | null; // foreign-per-EUR, cross-currency candidates only
	daysDiff: number;
}

export interface TransferCandidatesResult {
	source: TxLeg | null;
	mode: 'transfer' | 'conversion';
	/** Set when the source is already linked — the dialog shows the pair instead of candidates. */
	settled: TransferPair | null;
	candidates: TransferCandidateItem[];
}

/**
 * Everything the pairing dialog needs for `txId` in one round-trip: the settled pair
 * if already linked, otherwise the candidate counterparts. Each candidate is evaluated
 * on its own merits rather than a hard source-derived mode: a same-currency mirror
 * amount surfaces as a transfer, an opposite currency-class leg as a cross-currency
 * conversion. The conversion side does NOT require the counterpart to be flagged
 * `isFxCandidate` (mirroring `resolveForeignAnchor`), so unflagged / cross-bank legs
 * still appear. Window is ±`TRANSFER_MATCH_WINDOW_DAYS` for manual reconciliation.
 */
export async function queryTransferCandidates(
	accessibleIds: string[],
	txId: string
): Promise<TransferCandidatesResult> {
	if (accessibleIds.length === 0)
		return { source: null, mode: 'transfer', settled: null, candidates: [] };

	const [legs, conversions] = await Promise.all([
		fetchAccessibleLegs(accessibleIds),
		db.select().from(currencyConversions)
	]);

	const source = legs.find((l) => l.id === txId);
	if (!source) return { source: null, mode: 'transfer', settled: null, candidates: [] };

	const byId = new Map<string, RawLeg>(legs.map((l) => [l.id, l]));
	const orient = (a: TxLeg, b: TxLeg): { out: TxLeg; in: TxLeg } =>
		a.amount <= 0 ? { out: a, in: b } : { out: b, in: a };

	const claimed = new Set<string>();
	for (const c of conversions) {
		if (c.fromTransactionId) claimed.add(c.fromTransactionId);
		if (c.toTransactionId) claimed.add(c.toTransactionId);
	}

	// Already linked? Return the pair and skip candidate search.
	const asConvLeg = conversions.find(
		(c) => c.fromTransactionId === txId || c.toTransactionId === txId
	);
	if (asConvLeg) {
		const from = asConvLeg.fromTransactionId ? byId.get(asConvLeg.fromTransactionId) : undefined;
		const to = asConvLeg.toTransactionId ? byId.get(asConvLeg.toTransactionId) : undefined;
		if (from && to) {
			return {
				source: toLeg(source),
				mode: 'conversion',
				settled: {
					kind: 'conversion',
					conversionId: asConvLeg.id,
					exchangeRate: parseFloat(asConvLeg.exchangeRate as unknown as string),
					confidence: asConvLeg.confidence as 'auto' | 'confirmed' | 'manual',
					...orient(toLeg(from), toLeg(to))
				},
				candidates: []
			};
		}
	}
	if (source.transferCounterpartId) {
		const counterpart = byId.get(source.transferCounterpartId);
		if (counterpart) {
			return {
				source: toLeg(source),
				mode: 'transfer',
				settled: {
					kind: 'transfer',
					conversionId: null,
					exchangeRate: null,
					confidence: null,
					...orient(toLeg(source), toLeg(counterpart))
				},
				candidates: []
			};
		}
	}

	const srcAmount = parseFloat(source.amount);
	const srcDate = source.accountingDate as unknown as Date;
	const srcPrimary = source.accountCurrency === PRIMARY_CURRENCY;
	// `mode` is only a label hint for the dialog title; each candidate below carries its
	// own `crossCurrency` flag and the dialog routes the link (transfer vs conversion) by it.
	const mode: 'transfer' | 'conversion' = source.isFxCandidate ? 'conversion' : 'transfer';

	const candidates: TransferCandidateItem[] = [];
	for (const c of legs) {
		if (c.id === source.id || c.bankAccountId === source.bankAccountId) continue;
		const cAmount = parseFloat(c.amount);
		if (cAmount === 0 || srcAmount === 0 || cAmount > 0 === srcAmount > 0) continue; // opposite sign
		const days = dayDiff(srcDate, c.accountingDate as unknown as Date);
		if (days > TRANSFER_MATCH_WINDOW_DAYS) continue;
		if (c.transferCounterpartId !== null) continue; // already linked as a transfer

		// Same-currency mirror amount → a transfer link.
		if (c.currency === source.currency && Math.abs(cAmount) === Math.abs(srcAmount)) {
			candidates.push({
				...toLeg(c),
				crossCurrency: false,
				impliedRate: null,
				daysDiff: movementGap(source, c)
			});
			continue;
		}

		// Opposite currency class (one EUR, one foreign) → a cross-currency conversion.
		// The counterpart need NOT be flagged `isFxCandidate` — matching mirrors
		// `resolveForeignAnchor` so unflagged / cross-bank legs still surface.
		if (!claimed.has(c.id) && (c.accountCurrency === PRIMARY_CURRENCY) !== srcPrimary) {
			const eurAmt = srcPrimary ? Math.abs(srcAmount) : Math.abs(cAmount);
			const foreignAmt = srcPrimary ? Math.abs(cAmount) : Math.abs(srcAmount);
			candidates.push({
				...toLeg(c),
				crossCurrency: true,
				impliedRate: eurAmt > 0 ? foreignAmt / eurAmt : null,
				daysDiff: movementGap(source, c)
			});
		}
	}

	// Best evidence first (same rules as the automatic matcher), then closest date.
	const scores = await scoreTransferCandidates(
		accessibleIds,
		source.id,
		candidates.filter((c) => !c.crossCurrency).map((c) => c.id)
	);
	const scoreOf = (c: TransferCandidateItem) => scores.get(c.id) ?? 0;
	candidates.sort((a, b) => scoreOf(b) - scoreOf(a) || a.daysDiff - b.daysDiff);
	return { source: toLeg(source), mode, settled: null, candidates };
}

export interface PairableItem extends TxLeg {
	/** True when linking would create a cross-currency conversion (different currency class). */
	crossCurrency: boolean;
	/** Foreign-per-EUR rate the pair would imply, when exactly one leg is EUR. */
	impliedRate: number | null;
	/** Whole-day gap from the source transaction (for a proximity hint). */
	daysDiff: number;
}

export interface PairableResult {
	source: TxLeg | null;
	items: PairableItem[];
}

const PAIRABLE_LIMIT = 100;

/**
 * Backs the manual "pair with another transaction" browser. Unlike
 * `queryTransferCandidates` (strict auto-match on sign/amount/date), this returns
 * ANY still-unlinked transaction from an account OTHER than the source's, optionally
 * narrowed by a LIKE match on description or notes. Correctness of a chosen pair
 * (opposite sign, EUR-vs-foreign) is enforced at link time by the write endpoints.
 */
export async function queryPairableTransactions(
	accessibleIds: string[],
	txId: string,
	q: string
): Promise<PairableResult> {
	if (accessibleIds.length === 0) return { source: null, items: [] };

	// Source leg — need its account, currency, amount and date to shape the preview.
	const [source] = (await db
		.select({
			id: transactions.id,
			description: transactions.description,
			accountingDate: transactions.accountingDate,
			valueDate: transactions.valueDate,
			notes: transactions.notes,
			amount: transactions.amount,
			currency: transactions.currency,
			amountEur: transactions.amountEur,
			accountCurrency: bankAccounts.currency,
			bankAccountId: transactions.bankAccountId,
			accountName: bankAccounts.displayName
		})
		.from(transactions)
		.innerJoin(bankAccounts, eq(transactions.bankAccountId, bankAccounts.id))
		.where(eq(transactions.id, txId))
		.limit(1)) as unknown as RawLeg[];

	if (!source || !accessibleIds.includes(source.bankAccountId)) return { source: null, items: [] };

	// Ids already claimed by a conversion — excluded so we never double-link.
	const convLegs = await db
		.select({
			fromTransactionId: currencyConversions.fromTransactionId,
			toTransactionId: currencyConversions.toTransactionId
		})
		.from(currencyConversions);
	const claimed = new Set<string>();
	for (const c of convLegs) {
		if (c.fromTransactionId) claimed.add(c.fromTransactionId);
		if (c.toTransactionId) claimed.add(c.toTransactionId);
	}

	const term = q.trim();
	const search = term
		? or(ilike(transactions.description, `%${term}%`), ilike(transactions.notes, `%${term}%`))
		: undefined;

	// Bound the browse to ±TRANSFER_MATCH_WINDOW_DAYS around the source date so the LIMIT
	// stays meaningful and the user isn't shown unrelated far-off transactions. Compare on
	// `::date` (whole-day, matching `dayDiff`).
	const windowDate = source.accountingDate as unknown as Date;
	const lowerStr = subDays(windowDate, TRANSFER_MATCH_WINDOW_DAYS).toISOString().split('T')[0];
	const upperStr = addDays(windowDate, TRANSFER_MATCH_WINDOW_DAYS).toISOString().split('T')[0];

	const rows = (await db
		.select({
			id: transactions.id,
			description: transactions.description,
			accountingDate: transactions.accountingDate,
			valueDate: transactions.valueDate,
			notes: transactions.notes,
			amount: transactions.amount,
			currency: transactions.currency,
			amountEur: transactions.amountEur,
			accountCurrency: bankAccounts.currency,
			bankAccountId: transactions.bankAccountId,
			accountName: bankAccounts.displayName
		})
		.from(transactions)
		.innerJoin(bankAccounts, eq(transactions.bankAccountId, bankAccounts.id))
		.where(
			and(
				inArray(transactions.bankAccountId, accessibleIds),
				ne(transactions.bankAccountId, source.bankAccountId),
				eq(transactions.isOpeningBalance, false),
				isNull(transactions.transferCounterpartId),
				sql`${transactions.accountingDate}::date >= ${lowerStr}::date`,
				sql`${transactions.accountingDate}::date <= ${upperStr}::date`,
				search
			)
		)
		.orderBy(desc(transactions.accountingDate))
		.limit(PAIRABLE_LIMIT)) as unknown as RawLeg[];

	const srcAmount = parseFloat(source.amount);
	const srcPrimary = source.accountCurrency === PRIMARY_CURRENCY;

	const items: PairableItem[] = rows
		.filter((r) => !claimed.has(r.id))
		.map((r) => {
			const crossCurrency = r.accountCurrency !== source.accountCurrency;
			const cAmount = parseFloat(r.amount);
			const oneEur = srcPrimary !== (r.accountCurrency === PRIMARY_CURRENCY);
			const eurAmt = srcPrimary ? Math.abs(srcAmount) : Math.abs(cAmount);
			const foreignAmt = srcPrimary ? Math.abs(cAmount) : Math.abs(srcAmount);
			return {
				...toLeg(r),
				crossCurrency,
				impliedRate: crossCurrency && oneEur && eurAmt > 0 ? foreignAmt / eurAmt : null,
				daysDiff: movementGap(source, r)
			};
		});

	return { source: toLeg(source), items };
}

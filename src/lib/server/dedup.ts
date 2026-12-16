import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { db } from './db/index.js';
import { transactions } from './db/schema.js';
import type { NormalizedTransaction, DedupResult, EnrichmentDelta } from './parsers/types.js';
import { computeEnrichmentDelta, type EnrichableExisting } from './enrichment.js';

/**
 * The subset of an existing transaction the dedup engine needs to decide an action
 * and compute an enrichment delta.
 */
interface ExistingRow extends EnrichableExisting {
	id: string;
	status: 'pending' | 'posted' | 'review' | 'reverted';
}

/** An existing row plus the keys the matcher compares on. */
interface Candidate extends ExistingRow {
	/** Wall-clock `yyyy-MM-ddTHH:mm:ss` — the stored accountingDate, exact instant. */
	instantKey: string;
	/** `yyyy-MM-dd` — the stored accountingDate's calendar day. */
	dayKey: string;
	amount: number;
	description: string;
	/** The bank's own unique id, when its export has one. */
	externalId: string | null;
}

/**
 * Decide whether an incoming row's status finalises an existing one.
 * Returns the new status to apply, or null when there is nothing to change.
 *
 *  - pending → posted / reverted: a provisional row settled (or was returned).
 *  - posted  → reverted:          a settled charge was later returned/cancelled.
 *
 * We never downgrade (posted → pending), never un-revert, and leave `review` rows to
 * manual resolution.
 */
function statusTransition(
	existing: ExistingRow['status'],
	incoming: NormalizedTransaction['status']
): NormalizedTransaction['status'] | null {
	if (existing === incoming) return null;
	if (existing === 'pending' && (incoming === 'posted' || incoming === 'reverted')) return incoming;
	if (existing === 'posted' && incoming === 'reverted') return 'reverted';
	return null;
}

/** Stored accountingDate → exact-instant key. Wall clock, same convention as the parser (UTC). */
function instantKeyOf(d: Date): string {
	return d.toISOString().slice(0, 19);
}

/** Calendar-day key (`yyyy-MM-dd`, UTC wall clock). */
function dayKeyOf(d: Date): string {
	return d.toISOString().slice(0, 10);
}

/** Amounts are stored at 4 dp; compare at the same precision. */
function round4(n: number): number {
	return Math.round(n * 10000) / 10000;
}

/**
 * Resolve a row against the file's own phase outcome. A matched existing row can satisfy at
 * most ONE file row (`claimed`) — this is what keeps identical same-day twins apart.
 */
function resolveExactMatch(existing: ExistingRow, row: NormalizedTransaction): DedupResult {
	const enrichment = computeEnrichmentDelta(existing, row);
	if (statusTransition(existing.status, row.status))
		return { action: 'update_status', existingId: existing.id, enrichment };
	if (enrichment) return { action: 'update_enrichment', existingId: existing.id, enrichment };
	return { action: 'skip', existingId: existing.id };
}

/**
 * Classify every row of one upload against the account's existing transactions, returning
 * one result per input row (same order).
 *
 * This is a multiset match, not a per-row lookup. Each existing row is claimed by at most
 * one file row, so when a file contains N identical rows and the DB holds M of them:
 *   - the first min(N, M) file rows are matched (skip / enrichment / status update);
 *   - the remaining N − M rows are inserted;
 *   - no existing row is left over to be mistaken for a deletion.
 *
 * Phases run over the WHOLE file, strongest evidence first, so a weak match never steals a
 * row that an exact match needs:
 *   0. internalId — an id echoed back by a Clair export (authoritative).
 *   0b. externalId — the bank's own id for the row. Two rows with DIFFERENT external ids are
 *      different transactions, so no later phase may match them however alike they look.
 *   1. same instant (to the second) + amount + description.
 *   2. same calendar day + amount + description (a date-only export has no time).
 *   3. amount only, same instant else same day, among rows still unclaimed:
 *      exactly one candidate → `update_desc` (the description changed); more than one →
 *      `review`; none → insert.
 * Anything unmatched is inserted.
 *
 * Enrichment (edited Category / Notes / City cells) is diffed on every match; see
 * computeEnrichmentDelta. A same-day twin that the file lists twice but the DB lists once
 * therefore inserts the second copy — the case the previous per-row lookup silently dropped.
 */
export async function classifyBatch(
	rows: NormalizedTransaction[],
	bankAccountId: string
): Promise<DedupResult[]> {
	const results: (DedupResult | undefined)[] = new Array(rows.length);
	if (rows.length === 0) return [];

	// ── Load the candidate pool once: the file's day window plus any internalId hits.
	let minDay = dayKeyOf(rows[0].accountingDate);
	let maxDay = minDay;
	for (const r of rows) {
		const d = dayKeyOf(r.accountingDate);
		if (d < minDay) minDay = d;
		if (d > maxDay) maxDay = d;
	}
	const externalIds = [...new Set(rows.map((r) => r.externalId).filter((x): x is string => !!x))];
	const internalIds = [...new Set(rows.map((r) => r.internalId).filter((x): x is string => !!x))];

	const loaded = await db
		.select({
			id: transactions.id,
			status: transactions.status,
			category: transactions.category,
			categoryAI: transactions.categoryAI,
			categoryOverride: transactions.categoryOverride,
			costGroup: transactions.costGroup,
			notes: transactions.notes,
			city: transactions.city,
			amount: transactions.amount,
			description: transactions.description,
			externalId: transactions.externalId,
			instantKey: sql<string>`to_char(${transactions.accountingDate}, 'YYYY-MM-DD"T"HH24:MI:SS')`
		})
		.from(transactions)
		.where(
			and(
				eq(transactions.bankAccountId, bankAccountId),
				eq(transactions.isOpeningBalance, false),
				sql`${transactions.accountingDate}::date BETWEEN ${minDay}::date AND ${maxDay}::date`
			)
		);

	const pool: Candidate[] = loaded.map((r) => ({
		id: r.id,
		status: r.status,
		category: r.category,
		categoryAI: r.categoryAI,
		categoryOverride: r.categoryOverride,
		costGroup: r.costGroup,
		notes: r.notes,
		city: r.city,
		amount: round4(Number(r.amount)),
		description: r.description,
		externalId: r.externalId,
		instantKey: r.instantKey,
		dayKey: r.instantKey.slice(0, 10)
	}));

	const byId = new Map<string, Candidate>();
	const byExternalId = new Map<string, Candidate>();
	if (internalIds.length > 0 || externalIds.length > 0) {
		const idHits = await db
			.select({
				id: transactions.id,
				status: transactions.status,
				category: transactions.category,
				categoryAI: transactions.categoryAI,
				categoryOverride: transactions.categoryOverride,
				costGroup: transactions.costGroup,
				notes: transactions.notes,
				city: transactions.city,
				amount: transactions.amount,
				description: transactions.description,
				externalId: transactions.externalId,
				instantKey: sql<string>`to_char(${transactions.accountingDate}, 'YYYY-MM-DD"T"HH24:MI:SS')`
			})
			.from(transactions)
			.where(
				and(
					eq(transactions.bankAccountId, bankAccountId),
					or(inArray(transactions.id, internalIds), inArray(transactions.externalId, externalIds))
				)
			);
		for (const r of idHits) {
			const hit: Candidate = {
				...r,
				amount: round4(Number(r.amount)),
				dayKey: r.instantKey.slice(0, 10)
			};
			byId.set(hit.id, hit);
			if (hit.externalId) byExternalId.set(hit.externalId, hit);
		}
	}

	const claimed = new Set<string>();
	const claim = (c: Candidate) => claimed.add(c.id);
	const free = (c: Candidate) => !claimed.has(c.id);

	// ── Phase 0: internalId
	rows.forEach((row, i) => {
		if (!row.internalId) return;
		const c = byId.get(row.internalId);
		if (!c || claimed.has(c.id)) return;
		claim(c);
		results[i] = resolveExactMatch(c, row);
	});

	// ── Phase 0b: externalId
	const seenExternalIds = new Set<string>();
	rows.forEach((row, i) => {
		if (results[i] || !row.externalId) return;
		const c = byExternalId.get(row.externalId);
		if (c && free(c)) {
			claim(c);
			results[i] = resolveExactMatch(c, row);
		} else if (c || seenExternalIds.has(row.externalId)) {
			results[i] = { action: 'skip' }; // the file lists the same bank row twice
		}
		seenExternalIds.add(row.externalId);
	});
	const maybeSame = (c: Candidate, row: NormalizedTransaction) =>
		!c.externalId || !row.externalId || c.externalId === row.externalId;

	// Helpers for the exact-key phases
	const rowAmount = (r: NormalizedTransaction) => round4(r.amount);
	const rowInstant = (r: NormalizedTransaction) => instantKeyOf(r.accountingDate);
	const rowDay = (r: NormalizedTransaction) => dayKeyOf(r.accountingDate);

	// ── Phase 1 & 2: amount + description, same instant then same day
	for (const phase of ['instant', 'day'] as const) {
		rows.forEach((row, i) => {
			if (results[i]) return;
			const key = phase === 'instant' ? rowInstant(row) : rowDay(row);
			const amt = rowAmount(row);
			const hit = pool.find(
				(c) =>
					free(c) &&
					maybeSame(c, row) &&
					(phase === 'instant' ? c.instantKey === key : c.dayKey === key) &&
					c.amount === amt &&
					c.description === row.description
			);
			if (!hit) return;
			claim(hit);
			results[i] = resolveExactMatch(hit, row);
		});
	}

	// ── Phase 3: amount only (description may have changed)
	rows.forEach((row, i) => {
		if (results[i]) return;
		const amt = rowAmount(row);
		const sameInstant = pool.filter(
			(c) => free(c) && maybeSame(c, row) && c.instantKey === rowInstant(row) && c.amount === amt
		);
		const candidates =
			sameInstant.length > 0
				? sameInstant
				: pool.filter(
						(c) => free(c) && maybeSame(c, row) && c.dayKey === rowDay(row) && c.amount === amt
					);

		if (candidates.length === 1) {
			const c = candidates[0];
			claim(c);
			const enrichment = computeEnrichmentDelta(c, row);
			if (statusTransition(c.status, row.status))
				results[i] = { action: 'update_status', existingId: c.id, enrichment };
			else results[i] = { action: 'update_desc', existingId: c.id, enrichment };
		} else if (candidates.length > 1) {
			results[i] = { action: 'review' };
		} else {
			results[i] = { action: 'insert' };
		}
	});

	return results.map((r) => r ?? { action: 'insert' });
}

/**
 * Single-row classification, kept for callers that have one row (dry-run harnesses). Uses the
 * same matcher as a one-row batch, so it never claims more than one existing row.
 */
export async function classifyRow(
	row: NormalizedTransaction,
	bankAccountId: string
): Promise<DedupResult> {
	const [result] = await classifyBatch([row], bankAccountId);
	return result;
}

/**
 * Apply a status transition (pending → posted/reverted, or posted → reverted).
 * Refreshes the bank-owned fields that can change on settlement (status, amount, fee,
 * valueDate). Only touches system-owned fields — never category, notes, city, tags.
 */
export async function applyStatusUpdate(
	existingId: string,
	row: NormalizedTransaction
): Promise<void> {
	await db
		.update(transactions)
		.set({
			status: row.status,
			amount: row.amount.toFixed(4),
			fee: row.fee.toFixed(4),
			tax: (row.tax ?? 0).toFixed(4),
			valueDate: row.valueDate,
			updatedAt: new Date()
			// Intentionally NOT updating: category, categoryOverride, notes, city, tags
		})
		.where(eq(transactions.id, existingId));
}

/**
 * Update the description of an existing transaction (same amount, description changed).
 */
export async function applyDescUpdate(
	existingId: string,
	row: NormalizedTransaction
): Promise<void> {
	await db
		.update(transactions)
		.set({
			description: row.description,
			updatedAt: new Date()
		})
		.where(eq(transactions.id, existingId));
}

/**
 * Apply an enrichment delta (edited Category / Notes / City) onto an existing row.
 *
 * A changed category is written as `categoryOverride` (a human decision) — the raw
 * `category` and AI `categoryAI` columns are left untouched, so provenance and the
 * AI-skip guard stay intact and repeated round-trips are idempotent. `overrideById`
 * records who imported the edit.
 */
export async function applyEnrichmentUpdate(
	existingId: string,
	delta: EnrichmentDelta,
	overrideById: string
): Promise<void> {
	const set: Partial<typeof transactions.$inferInsert> = { updatedAt: new Date() };
	if (delta.categoryOverride !== undefined) {
		set.categoryOverride = delta.categoryOverride;
		set.categoryOverrideById = overrideById;
	}
	if (delta.costGroup !== undefined) {
		set.costGroup = delta.costGroup;
		set.costGroupById = overrideById;
	}
	if (delta.notes !== undefined) set.notes = delta.notes;
	if (delta.city !== undefined) set.city = delta.city;

	await db.update(transactions).set(set).where(eq(transactions.id, existingId));
}

/**
 * Dry-run summary used by the preview step so it can show the same New / Duplicates /
 * Updates / Review breakdown the import will produce — without writing anything.
 *
 * The action → bucket mapping MUST stay in sync with the import loop in
 * routes/api/accounts/[id]/import/+server.ts:
 *   insert → new · review → review ·
 *   update_status|update_desc|update_enrichment → update · skip → duplicate
 */
export interface ClassificationSummary {
	newCount: number;
	duplicateCount: number;
	updateCount: number;
	reviewCount: number;
}

export interface UploadClassification {
	summary: ClassificationSummary;
	/** Per-row results, aligned to the input rows. The import loop consumes these directly. */
	results: DedupResult[];
	/**
	 * Ids of existing transactions the file matched — every `skip`/`update_*` row. Powers
	 * deleted-record detection (see reconcile.ts): any in-window existing row NOT in this set
	 * is absent from the uploaded file. Because matching is claim-based, an identical twin
	 * pair maps to two distinct ids, so neither is reported as missing.
	 */
	matchedExistingIds: Set<string>;
}

/**
 * Classify every row of an upload once, returning the per-row results, the
 * New/Duplicate/Update/Review summary, and the matched-id set. Used by both the preview
 * endpoint and the import endpoint so they cannot disagree.
 */
export async function classifyUpload(
	rows: NormalizedTransaction[],
	bankAccountId: string
): Promise<UploadClassification> {
	const results = await classifyBatch(rows, bankAccountId);
	const summary: ClassificationSummary = {
		newCount: 0,
		duplicateCount: 0,
		updateCount: 0,
		reviewCount: 0
	};
	const matchedExistingIds = new Set<string>();

	for (const { action, existingId } of results) {
		if (existingId) matchedExistingIds.add(existingId);
		if (action === 'insert') summary.newCount++;
		else if (action === 'review') summary.reviewCount++;
		else if (
			action === 'update_status' ||
			action === 'update_desc' ||
			action === 'update_enrichment'
		)
			summary.updateCount++;
		else summary.duplicateCount++; // 'skip'
	}

	return { summary, results, matchedExistingIds };
}

export async function summarizeClassification(
	rows: NormalizedTransaction[],
	bankAccountId: string
): Promise<ClassificationSummary> {
	return (await classifyUpload(rows, bankAccountId)).summary;
}

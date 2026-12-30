import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { db } from './db/index.js';
import { transactions } from './db/schema.js';
import type { NormalizedTransaction, DedupResult, EnrichmentDelta } from './parsers/types.js';
import { computeEnrichmentDelta, type EnrichableExisting } from './enrichment.js';
import { CROSS_SOURCE_DAY_TOLERANCE } from '$lib/constants/bank-sync.js';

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
	/** The bank sync's id for the row (Enable Banking `entry_reference`). */
	providerRef: string | null;
	/** `yyyy-MM-dd` of the stored valueDate, or null. */
	valueDayKey: string | null;
	/** Where the stored row came from: only a synced row's wording may be refreshed by a sync. */
	syncSource: 'csv_upload' | 'cron' | 'manual' | 'bank_sync';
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

/** Whole days between two `yyyy-MM-dd` keys. */
function daysApart(a: string, b: string): number {
	return Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;
}

/** Shift a `yyyy-MM-dd` key by n days. */
function shiftDay(day: string, n: number): string {
	return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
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
 *   0c. providerRef — a bank sync's id for the row. Same rule as externalId, but kept apart so a
 *      synced row can still match a file row (which never carries one).
 *   1. same instant (to the second) + amount + description.
 *   2. same calendar day + amount + description (a date-only export has no time).
 *   3. amount only, same instant else same day, among rows still unclaimed:
 *      exactly one candidate → `update_desc` (the description changed); more than one →
 *      `review`; none → insert.
 *   4. synced rows only (they carry a providerRef), against stored rows without one: same
 *      amount, booking or value day within CROSS_SOURCE_DAY_TOLERANCE, description ignored (a
 *      bank's API words a row differently from its export). One candidate → the same row;
 *      more → `review`.
 * Anything unmatched is inserted. A synced row that matches a stored row without a providerRef
 * comes back with `attachRef`, so the import stores the ref for the next sync. Phase 3 never
 * rewrites a description across sources: the stored wording (from the file) is kept.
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
	// Synced rows may sit a couple of days away from their file twin: widen the window for them.
	if (rows.some((r) => r.providerRef)) {
		minDay = shiftDay(minDay, -CROSS_SOURCE_DAY_TOLERANCE);
		maxDay = shiftDay(maxDay, CROSS_SOURCE_DAY_TOLERANCE);
	}
	const externalIds = [...new Set(rows.map((r) => r.externalId).filter((x): x is string => !!x))];
	const providerRefs = [...new Set(rows.map((r) => r.providerRef).filter((x): x is string => !!x))];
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
			providerRef: transactions.providerRef,
			syncSource: transactions.syncSource,
			valueDayKey: sql<string | null>`to_char(${transactions.valueDate}, 'YYYY-MM-DD')`,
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
		providerRef: r.providerRef,
		syncSource: r.syncSource,
		valueDayKey: r.valueDayKey,
		instantKey: r.instantKey,
		dayKey: r.instantKey.slice(0, 10)
	}));

	const byId = new Map<string, Candidate>();
	const byExternalId = new Map<string, Candidate>();
	const byProviderRef = new Map<string, Candidate>();
	if (internalIds.length > 0 || externalIds.length > 0 || providerRefs.length > 0) {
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
				providerRef: transactions.providerRef,
				syncSource: transactions.syncSource,
				valueDayKey: sql<string | null>`to_char(${transactions.valueDate}, 'YYYY-MM-DD')`,
				instantKey: sql<string>`to_char(${transactions.accountingDate}, 'YYYY-MM-DD"T"HH24:MI:SS')`
			})
			.from(transactions)
			.where(
				and(
					eq(transactions.bankAccountId, bankAccountId),
					or(
						inArray(transactions.id, internalIds),
						inArray(transactions.externalId, externalIds),
						inArray(transactions.providerRef, providerRefs)
					)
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
			if (hit.providerRef) byProviderRef.set(hit.providerRef, hit);
		}
	}

	const claimed = new Set<string>();
	const claim = (c: Candidate) => claimed.add(c.id);
	const free = (c: Candidate) => !claimed.has(c.id);
	// A synced row matched to a stored row without a ref: the import stores the ref.
	const withRef = (c: Candidate, row: NormalizedTransaction, r: DedupResult): DedupResult =>
		row.providerRef && !c.providerRef ? { ...r, attachRef: true } : r;
	// A synced row against a stored row that never was (a file row): wording always differs.
	const crossSource = (c: Candidate, row: NormalizedTransaction) =>
		!!row.providerRef && !c.providerRef;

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

	// ── Phase 0c: providerRef
	// An earlier sync's own *review* row (a possible duplicate it couldn't settle) is not an
	// answer: the row goes through the other phases again, with the review row held aside, and
	// replaces it when it finds its twin (see the end). Otherwise it stays that review row.
	const seenProviderRefs = new Set<string>();
	const heldReview = new Map<number, Candidate>();
	rows.forEach((row, i) => {
		if (results[i] || !row.providerRef) return;
		const c = byProviderRef.get(row.providerRef);
		if (c && free(c) && c.status === 'review' && c.syncSource === 'bank_sync') {
			claim(c); // held aside: no other row may match it
			heldReview.set(i, c);
		} else if (c && free(c)) {
			claim(c);
			const r = resolveExactMatch(c, row);
			// Same bank row, cleaner wording (e.g. the bank's "/TXT/D|" marker, stripped since):
			// refresh the stored description. Only between two synced rows: a file row keeps its own.
			results[i] =
				r.action === 'skip' && c.syncSource === 'bank_sync' && c.description !== row.description
					? { action: 'update_desc', existingId: c.id }
					: r;
		} else if (c || seenProviderRefs.has(row.providerRef)) {
			results[i] = { action: 'skip' }; // the sync returned the same bank row twice
		}
		seenProviderRefs.add(row.providerRef);
	});

	const maybeSame = (c: Candidate, row: NormalizedTransaction) =>
		(!c.externalId || !row.externalId || c.externalId === row.externalId) &&
		(!c.providerRef || !row.providerRef || c.providerRef === row.providerRef);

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
			results[i] = withRef(hit, row, resolveExactMatch(hit, row));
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
			if (crossSource(c, row)) {
				// Same row from the other source: keep the stored description.
				results[i] = withRef(c, row, resolveExactMatch(c, row));
				return;
			}
			const enrichment = computeEnrichmentDelta(c, row);
			if (statusTransition(c.status, row.status))
				results[i] = withRef(c, row, { action: 'update_status', existingId: c.id, enrichment });
			else results[i] = withRef(c, row, { action: 'update_desc', existingId: c.id, enrichment });
		} else if (candidates.length > 1) {
			results[i] = { action: 'review' };
		}
		// No candidate: a synced row gets one more chance in phase 4, anything else is inserted.
	});

	// ── Phase 4: synced row vs. a file row, a few days apart, description ignored
	rows.forEach((row, i) => {
		if (results[i] || !row.providerRef) return;
		const amt = rowAmount(row);
		const days = [rowDay(row), row.valueDate ? dayKeyOf(row.valueDate) : null].filter(
			(d): d is string => !!d
		);
		const near = (c: Candidate) =>
			[c.dayKey, c.valueDayKey]
				.filter((d): d is string => !!d)
				.some((cd) => days.some((d) => daysApart(cd, d) <= CROSS_SOURCE_DAY_TOLERANCE));
		const candidates = pool.filter(
			(c) => free(c) && !c.providerRef && maybeSame(c, row) && c.amount === amt && near(c)
		);
		if (candidates.length === 1) {
			const c = candidates[0];
			claim(c);
			results[i] = withRef(c, row, resolveExactMatch(c, row));
		} else if (candidates.length > 1) {
			results[i] = { action: 'review' };
		}
	});

	// ── Held review rows: replaced when their row found a twin, kept otherwise.
	for (const [i, review] of heldReview) {
		const r = results[i];
		if (r?.existingId) results[i] = { ...r, supersedes: review.id };
		else
			results[i] =
				review.description !== rows[i].description
					? { action: 'update_desc', existingId: review.id }
					: { action: 'skip', existingId: review.id };
	}

	// Array.from, not .map: `results` is sparse and .map skips its holes.
	return Array.from(results, (r) => r ?? { action: 'insert' });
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
 * Store a synced row's ref on the stored row it matched (one imported from a file), and fill in
 * what the file lacked: counterparty name and IBAN digits, value date. Never overwrites a value
 * already there, never touches user fields.
 */
export async function applyProviderRef(
	existingId: string,
	row: NormalizedTransaction
): Promise<void> {
	if (!row.providerRef) return;
	const name = row.counterpartyName ?? null;
	await db
		.update(transactions)
		.set({
			providerRef: row.providerRef,
			counterpartyIbanLast4: sql`COALESCE(${transactions.counterpartyIbanLast4}, ${row.counterpartyIbanLast4 ?? null})`,
			debtorName: sql`COALESCE(${transactions.debtorName}, ${row.amount >= 0 ? name : null})`,
			creditorName: sql`COALESCE(${transactions.creditorName}, ${row.amount < 0 ? name : null})`,
			valueDate: sql`COALESCE(${transactions.valueDate}, ${row.valueDate?.toISOString() ?? null}::timestamp)`,
			updatedAt: new Date()
		})
		.where(eq(transactions.id, existingId));
}

/**
 * Remove an earlier sync's review row that a later sync matched to its real twin. Only when no
 * one has touched it: no category / city / cost group set by hand, no notes other than the
 * bank's, no transfer or
 * conversion pair, no shares or links. Returns whether it was removed (a touched row stays in
 * review for the user to decide).
 */
export async function removeSupersededReview(
	reviewId: string,
	/** The notes the bank sends for it now: notes equal to these are the bank's, not the user's. */
	bankNotes: string | null
): Promise<boolean> {
	const deleted = await db
		.delete(transactions)
		.where(
			and(
				eq(transactions.id, reviewId),
				eq(transactions.status, 'review'),
				eq(transactions.syncSource, 'bank_sync'),
				sql`${transactions.categoryOverride} IS NULL`,
				sql`(${transactions.notes} IS NULL OR ${transactions.notes} = ${bankNotes})`,
				sql`${transactions.city} IS NULL`,
				sql`${transactions.costGroup} IS NULL`,
				sql`${transactions.transferCounterpartId} IS NULL`,
				sql`${transactions.conversionCounterpartId} IS NULL`,
				sql`NOT EXISTS (SELECT 1 FROM core.transaction_shares s WHERE s.transaction_id = ${transactions.id})`,
				sql`NOT EXISTS (SELECT 1 FROM core.transaction_links l WHERE l.from_tx_id = ${transactions.id} OR l.to_tx_id = ${transactions.id})`
			)
		)
		.returning({ id: transactions.id });
	return deleted.length > 0;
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
 * server/import/ingest.ts:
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

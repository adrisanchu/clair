import { and, eq, isNull, max } from 'drizzle-orm';
import { db } from '$lib/server/db/index.js';
import {
	bankAccounts,
	categories,
	costGroups,
	csvUploads,
	transactions,
	transactionSecurities,
	type UploadOutcomeChange
} from '$lib/server/db/schema.js';
import {
	classifyBatch,
	applyStatusUpdate,
	applyDescUpdate,
	applyEnrichmentUpdate,
	applyProviderRef,
	removeSupersededReview
} from '$lib/server/dedup.js';
import { anchorBalance, refreshCurrentBalance } from '$lib/server/balance.js';
import { detectAndLinkTransfers } from '$lib/server/transfer-detector.js';
import { detectFxPairs, rescanWorkspaceConversions } from '$lib/server/currency-converter.js';
import { autoTagUpload } from '$lib/server/ai/auto-tag.js';
import {
	applyConfirmedStreams,
	refreshStreamSuggestions
} from '$lib/server/recurring-stream-detector.js';
import type { NormalizedTransaction, SecurityDetails } from '$lib/server/parsers/types.js';
import { CATEGORY_PALETTE } from '$lib/constants/colors.js';
import { DEFAULT_CATEGORY_KIND } from '$lib/constants/categories.js';
import type { UploadSource } from '$lib/constants/bank-sync.js';

// ─── The import core ───────────────────────────────────────────────────────
// Everything that happens to a batch of NormalizedTransactions once a source produced them:
// dedup, insert, balance anchoring, new categories, transfers, conversions, recurring
// streams and AI tagging. Shared by file uploads (api/accounts/[id]/import) and bank syncs
// (server/bank-sync/sync.ts), so both behave the same past the parsing step.

export interface IngestOptions {
	account: typeof bankAccounts.$inferSelect;
	rows: NormalizedTransaction[];
	/** Rows the source dropped (unparseable lines); only counted. */
	skippedCount?: number;
	userId: string;
	/** Accounts the user can see: transfer detection pairs within them. */
	accessibleIds: string[];
	source: UploadSource;
	/** The file's name, or a label such as "Bank sync 2026-12-27". */
	label: string;
	/** Stored on the upload record (NOT NULL). */
	bankProfileId: string;
	/** The bank's balance as of `asOf` (yyyy-MM-dd, null = after the last row) to anchor to. */
	balance?: { amount: number; asOf: string | null } | null;
}

export interface IngestResult {
	uploadId: string;
	imported: number;
	flagged: number;
	statusUpdates: number;
	enrichmentUpdates: number;
	duplicates: number;
	/** Review rows of an earlier sync removed because this run found their real twin. */
	resolvedReviews: number;
	unresolvedTransfers: Awaited<ReturnType<typeof detectAndLinkTransfers>>;
	detectedConversions: Awaited<ReturnType<typeof detectFxPairs>>;
	newCategories: Array<{ name: string; color: string }>;
	newCostGroups: Array<{ name: string; color: string }>;
	pendingStreams: Awaited<ReturnType<typeof refreshStreamSuggestions>>;
	aiTagged: number;
}

export async function ingestRows(opts: IngestOptions): Promise<IngestResult> {
	const { account, rows, userId, accessibleIds } = opts;

	// Create the upload record first (transactions reference it)
	const [upload] = await db
		.insert(csvUploads)
		.values({
			bankAccountId: account.id,
			userId,
			filename: opts.label,
			source: opts.source,
			bankProfileId: opts.bankProfileId,
			rowCount: rows.length + (opts.skippedCount ?? 0),
			importedCount: 0,
			duplicateCount: 0,
			flaggedCount: 0,
			statusUpdates: 0
		})
		.returning({ id: csvUploads.id });

	let importedCount = 0;
	let duplicateCount = 0;
	// Counts every matched-row update (status upgrade, description change, and/or
	// enrichment edit). Surfaced to the user as the "Updated" tile.
	let statusUpdatesCount = 0;
	// Subset of the above where edited Category/Notes/City were applied — for telemetry.
	let enrichmentUpdatesCount = 0;
	let flaggedCount = 0;
	let resolvedReviews = 0;

	// Per-row outcomes for transparency: which existing rows were updated (and how)
	// and which were exact duplicates. Inserted ids are collected after the batch insert.
	const updatedIds: { id: string; change: UploadOutcomeChange }[] = [];
	const duplicateIds: string[] = [];

	const syncSource = opts.source === 'bank_sync' ? 'bank_sync' : 'csv_upload';
	const toInsert: (typeof transactions.$inferInsert & { id: string })[] = [];
	const securitiesToInsert: (typeof transactionSecurities.$inferInsert)[] = [];
	const queueInsert = (row: NormalizedTransaction, status: typeof row.status | 'review') => {
		const tx = buildTxInsert(row, account.id, upload.id, userId, status, syncSource);
		toInsert.push(tx);
		if (row.security) securitiesToInsert.push(buildSecurityInsert(tx.id, row.security));
	};

	// Multiset match over the whole batch: each existing row is claimed by at most one incoming
	// row, so identical same-day twins are kept distinct (see classifyBatch in dedup.ts).
	const classified = await classifyBatch(rows, account.id);

	for (const [i, row] of rows.entries()) {
		const dedup = classified[i];

		// An earlier sync's review row turned out to duplicate this row's twin: remove it first
		// (it holds the same ref), then the twin takes the ref.
		// A review row the user touched stays, and keeps the ref: the twin then doesn't take it,
		// so one bank row never has two holders.
		let keepsRef = false;
		if (dedup.supersedes) {
			if (await removeSupersededReview(dedup.supersedes, row.notes ?? null)) resolvedReviews++;
			else keepsRef = true;
		}
		// A synced row matched a stored one without its ref (imported from a file): store it.
		if (dedup.attachRef && dedup.existingId && !keepsRef)
			await applyProviderRef(dedup.existingId, row);

		if (dedup.action === 'insert') {
			queueInsert(row, row.status);
			importedCount++;
		} else if (dedup.action === 'review') {
			queueInsert(row, 'review');
			flaggedCount++;
		} else if (dedup.action === 'update_status' && dedup.existingId) {
			await applyStatusUpdate(dedup.existingId, row);
			if (dedup.enrichment) {
				await applyEnrichmentUpdate(dedup.existingId, dedup.enrichment, userId);
				enrichmentUpdatesCount++;
			}
			statusUpdatesCount++;
			updatedIds.push({ id: dedup.existingId, change: 'status' });
		} else if (dedup.action === 'update_desc' && dedup.existingId) {
			await applyDescUpdate(dedup.existingId, row);
			if (dedup.enrichment) {
				await applyEnrichmentUpdate(dedup.existingId, dedup.enrichment, userId);
				enrichmentUpdatesCount++;
			}
			statusUpdatesCount++;
			updatedIds.push({ id: dedup.existingId, change: 'desc' });
		} else if (dedup.action === 'update_enrichment' && dedup.existingId && dedup.enrichment) {
			await applyEnrichmentUpdate(dedup.existingId, dedup.enrichment, userId);
			enrichmentUpdatesCount++;
			statusUpdatesCount++;
			updatedIds.push({ id: dedup.existingId, change: 'enrichment' });
		} else {
			duplicateCount++;
			if (dedup.existingId) duplicateIds.push(dedup.existingId);
		}
	}

	const insertedIds: string[] = [];
	if (toInsert.length > 0) {
		await db.transaction(async (tx) => {
			await tx.insert(transactions).values(toInsert);
			if (securitiesToInsert.length > 0)
				await tx.insert(transactionSecurities).values(securitiesToInsert);
		});
		insertedIds.push(...toInsert.map((r) => r.id));
	}

	// Update upload with actual counts + per-row outcomes (for deep-linking)
	await db
		.update(csvUploads)
		.set({
			importedCount: importedCount + flaggedCount,
			duplicateCount,
			flaggedCount,
			statusUpdates: statusUpdatesCount,
			outcome: { insertedIds, updatedIds, duplicateIds }
		})
		.where(eq(csvUploads.id, upload.id));

	// Anchor the ledger to the known balance (opening row is derived from it). Runs after the
	// inserts so the derivation sees every row of this batch.
	if (opts.balance && Number.isFinite(opts.balance.amount)) {
		await anchorBalance(account.id, opts.balance.amount, opts.balance.asOf, userId);
	}

	// Mark account as active and refresh balance
	await db.update(bankAccounts).set({ status: 'active' }).where(eq(bankAccounts.id, account.id));

	await refreshCurrentBalance(account.id);

	// Detect and insert new categories + cost groups carried by the rows
	const newCategories = await upsertNewCategories(rows, account.workspaceId);
	const newCostGroups = await upsertNewCostGroups(rows, account.workspaceId);

	// Transfer auto-detection (scoped to the new rows, plus pending rows this batch settled: only
	// posted rows can be linked) and cross-currency conversion detection. Conversions rescan ALL
	// unresolved foreign anchors in the workspace — not just this batch — so a re-upload or a
	// late-arriving EUR funder still links. Exact-timestamp FX pairing runs first so it claims
	// both legs (either direction) before the looser anchor rescan handles only cross-bank /
	// off-timestamp leftovers.
	const fxPairs = await detectFxPairs(account.workspaceId);
	const settledIds = updatedIds.filter((u) => u.change === 'status').map((u) => u.id);
	const [unresolvedTransfers, rescanConversions] = await Promise.all([
		detectAndLinkTransfers([...insertedIds, ...settledIds], accessibleIds, userId),
		rescanWorkspaceConversions(account.workspaceId)
	]);
	const detectedConversions = [...fxPairs, ...rescanConversions];

	// Recurring inflow streams (#91): after transfers have linked, an unlinked inflow that recurs
	// (a payslip, a member's monthly contribution) is suggested for the user to classify.
	// Confirmed streams apply to the new rows first (a payslip becomes income before AI tagging).
	await applyConfirmedStreams(account.id, [...insertedIds, ...settledIds], userId);
	const pendingStreams = await refreshStreamSuggestions(account.workspaceId);

	// AI auto-tag uncategorised transactions (gracefully skips if no API key)
	const aiTagResult = await autoTagUpload(upload.id, account.workspaceId);

	return {
		uploadId: upload.id,
		imported: importedCount,
		flagged: flaggedCount,
		statusUpdates: statusUpdatesCount,
		enrichmentUpdates: enrichmentUpdatesCount,
		duplicates: duplicateCount,
		resolvedReviews,
		unresolvedTransfers,
		detectedConversions,
		newCategories,
		newCostGroups,
		pendingStreams,
		aiTagged: aiTagResult.tagged
	};
}

function randomCategoryColor(): string {
	return CATEGORY_PALETTE[Math.floor(Math.random() * CATEGORY_PALETTE.length)];
}

/**
 * Collect unique non-empty category values from parsed rows,
 * find which ones don't exist yet in the workspace, insert them,
 * and return the newly created category names.
 */
async function upsertNewCategories(
	rows: NormalizedTransaction[],
	workspaceId: string
): Promise<Array<{ name: string; color: string }>> {
	// Collect unique non-empty category names from the CSV
	const csvCategories = [
		...new Set(rows.map((r) => r.category?.trim()).filter(Boolean) as string[])
	];
	if (csvCategories.length === 0) return [];

	// Load existing category names for this workspace (lowercase for comparison)
	const existing = await db.query.categories.findMany({
		where: eq(categories.workspaceId, workspaceId),
		columns: { name: true }
	});
	const existingNames = new Set(existing.map((c) => c.name.toLowerCase()));

	// Filter to only the ones that don't exist yet
	const toCreate = csvCategories.filter((name) => !existingNames.has(name.toLowerCase()));
	if (toCreate.length === 0) return [];

	// Compute next sortOrder for top-level categories in this workspace
	const [{ maxOrder }] = await db
		.select({ maxOrder: max(categories.sortOrder) })
		.from(categories)
		.where(and(eq(categories.workspaceId, workspaceId), isNull(categories.parentId)));
	const startOrder = maxOrder != null ? maxOrder + 1 : 0;

	const inserted = await db
		.insert(categories)
		.values(
			toCreate.map((name, i) => ({
				workspaceId,
				name,
				color: randomCategoryColor(),
				kind: DEFAULT_CATEGORY_KIND, // top-level categories always carry a kind
				sortOrder: startOrder + i
			}))
		)
		.returning({ name: categories.name, color: categories.color });

	return inserted;
}

/**
 * Collect the unique cost-group labels carried by the CSV (only present when a Clair
 * export is re-imported), find which ones don't exist yet in the workspace registry,
 * insert them, and return the newly created cost-group names. Mirrors upsertNewCategories
 * but flat — cost groups have no hierarchy — and resolves the label directly (no mapping UI).
 */
async function upsertNewCostGroups(
	rows: NormalizedTransaction[],
	workspaceId: string
): Promise<Array<{ name: string; color: string }>> {
	const csvCostGroups = [
		...new Set(rows.map((r) => r.costGroup?.trim()).filter(Boolean) as string[])
	];
	if (csvCostGroups.length === 0) return [];

	const existing = await db.query.costGroups.findMany({
		where: eq(costGroups.workspaceId, workspaceId),
		columns: { name: true }
	});
	const existingNames = new Set(existing.map((c) => c.name.toLowerCase()));

	const toCreate = csvCostGroups.filter((name) => !existingNames.has(name.toLowerCase()));
	if (toCreate.length === 0) return [];

	const [{ maxOrder }] = await db
		.select({ maxOrder: max(costGroups.sortOrder) })
		.from(costGroups)
		.where(eq(costGroups.workspaceId, workspaceId));
	const startOrder = maxOrder != null ? maxOrder + 1 : 0;

	const inserted = await db
		.insert(costGroups)
		.values(
			toCreate.map((name, i) => ({
				workspaceId,
				name,
				color: randomCategoryColor(),
				sortOrder: startOrder + i
			}))
		)
		.returning({ name: costGroups.name, color: costGroups.color });

	return inserted;
}

function buildTxInsert(
	row: NormalizedTransaction,
	bankAccountId: string,
	csvUploadId: string,
	payerUserId: string,
	status: 'pending' | 'posted' | 'review' | 'reverted',
	syncSource: 'csv_upload' | 'bank_sync'
): typeof transactions.$inferInsert & { id: string } {
	return {
		id: crypto.randomUUID(), // set here so the row's security can reference it
		externalId: row.externalId ?? null,
		providerRef: row.providerRef ?? null,
		bankAccountId,
		csvUploadId,
		accountingDate: row.accountingDate,
		valueDate: row.valueDate,
		amount: row.amount.toFixed(4),
		fee: row.fee.toFixed(4),
		tax: (row.tax ?? 0).toFixed(4),
		currency: row.currency,
		amountOriginal: row.amountOriginal.toFixed(4),
		currencyOriginal: row.currencyOriginal,
		description: row.description,
		// The other party pays an incoming amount and receives an outgoing one.
		debtorName: row.amount >= 0 ? (row.counterpartyName ?? null) : null,
		creditorName: row.amount < 0 ? (row.counterpartyName ?? null) : null,
		counterpartyIbanLast4: row.counterpartyIbanLast4 ?? null,
		isTransfer: row.isTransferCandidate,
		isFxCandidate: row.isFxCandidate,
		category: row.category ?? null,
		costGroup: row.costGroup ?? null,
		city: row.city ?? null,
		notes: row.notes ?? null,
		originalOrder: row.sourceIndex,
		status,
		payerUserId,
		syncSource
	};
}

function buildSecurityInsert(
	transactionId: string,
	security: SecurityDetails
): typeof transactionSecurities.$inferInsert {
	return {
		transactionId,
		eventType: security.eventType,
		isin: security.isin,
		name: security.name,
		assetClass: security.assetClass,
		shares: security.shares?.toFixed(10) ?? null,
		price: security.price?.toFixed(10) ?? null
	};
}

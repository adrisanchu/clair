import { error, json } from '@sveltejs/kit';
import { and, eq, isNull, max } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '$lib/server/db/index.js';
import {
	bankAccounts,
	categories,
	costGroups,
	csvColumnMappings,
	csvUploads,
	transactions,
	transactionSecurities
} from '$lib/server/db/schema.js';
import { uploadAndParse, type ColumnOverrides } from '$lib/server/parsers/index.js';
import {
	classifyBatch,
	applyStatusUpdate,
	applyDescUpdate,
	applyEnrichmentUpdate
} from '$lib/server/dedup.js';
import { anchorBalance, refreshCurrentBalance } from '$lib/server/balance.js';
import { getAccessibleAccountIds } from '$lib/server/db/access.js';
import { detectAndLinkTransfers } from '$lib/server/transfer-detector.js';
import { detectFxPairs, rescanWorkspaceConversions } from '$lib/server/currency-converter.js';
import { autoTagUpload } from '$lib/server/ai/auto-tag.js';
import {
	applyConfirmedStreams,
	refreshStreamSuggestions
} from '$lib/server/recurring-stream-detector.js';
import type { NormalizedTransaction, SecurityDetails } from '$lib/server/parsers/types.js';
import type { UploadOutcomeChange } from '$lib/server/db/schema.js';

// ─── POST /api/accounts/[id]/import ───────────────────────────────────────────
// Parse a CSV, dedup against existing transactions, and persist to DB.

export const POST: RequestHandler = async ({ params, request, locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');

	const account = await db.query.bankAccounts.findFirst({
		where: and(eq(bankAccounts.id, params.id), isNull(bankAccounts.deletedAt))
	});
	if (!account) throw error(404, 'Account not found');
	const accessibleIds = await getAccessibleAccountIds(locals.user.id);
	if (!accessibleIds.includes(account.id)) throw error(403, 'Access denied to this account');

	const formData = await request.formData();
	const file = formData.get('file') as File | null;
	if (!file) throw error(400, 'No file provided');

	// Known balance to anchor the ledger to: the bank's balance as of `balanceAsOf` (yyyy-MM-dd,
	// normally the file's last row). Omitted → the ledger is left as it is.
	const currentBalanceRaw = formData.get('currentBalance') as string | null;
	const currentBalance = currentBalanceRaw?.trim()
		? parseFloat(currentBalanceRaw.trim().replace(',', '.'))
		: null;
	const balanceAsOfRaw = formData.get('balanceAsOf') as string | null;
	const balanceAsOf =
		balanceAsOfRaw && /^\d{4}-\d{2}-\d{2}$/.test(balanceAsOfRaw) ? balanceAsOfRaw : null;

	const columnMappingsRaw = formData.get('columnMappings') as string | null;
	const columnOverrides: ColumnOverrides = columnMappingsRaw ? JSON.parse(columnMappingsRaw) : null;

	// User-confirmed category mappings from the preview step
	const categoryMappingsRaw = formData.get('categoryMappings') as string | null;
	const confirmedCategoryMappings: Array<{ csvCategory: string; mappedTo: string | null }> | null =
		categoryMappingsRaw ? JSON.parse(categoryMappingsRaw) : null;

	let rows: Awaited<ReturnType<typeof uploadAndParse>>['result']['rows'];
	let skippedCount: number;
	// Cash accounts have no stored profile → uploadAndParse auto-detects (adaptive). Capture
	// the resolved profileId so the (NOT NULL) csvUploads.bankProfileId is always populated.
	let resolvedProfileId: string;

	try {
		({
			profileId: resolvedProfileId,
			result: { rows, skippedCount }
		} = await uploadAndParse(file, account.bankProfileId, columnOverrides));
	} catch (e) {
		throw error(400, e instanceof Error ? e.message : 'Could not parse file');
	}

	// Apply confirmed category mappings to parsed rows
	if (confirmedCategoryMappings && confirmedCategoryMappings.length > 0) {
		const categoryMap = new Map(
			confirmedCategoryMappings
				.filter((m) => m.mappedTo !== null)
				.map((m) => [m.csvCategory, m.mappedTo!])
		);
		for (const row of rows) {
			if (row.category && categoryMap.has(row.category)) {
				row.category = categoryMap.get(row.category)!;
			}
		}
	}

	// Create the upload record first (transactions reference it)
	const [upload] = await db
		.insert(csvUploads)
		.values({
			bankAccountId: account.id,
			userId: locals.user.id,
			filename: file.name,
			bankProfileId: account.bankProfileId ?? resolvedProfileId,
			rowCount: rows.length + skippedCount,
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

	// Per-row outcomes for transparency: which existing rows were updated (and how)
	// and which were exact duplicates. Inserted ids are collected after the batch insert.
	const updatedIds: { id: string; change: UploadOutcomeChange }[] = [];
	const duplicateIds: string[] = [];

	const toInsert: (typeof transactions.$inferInsert & { id: string })[] = [];
	const securitiesToInsert: (typeof transactionSecurities.$inferInsert)[] = [];
	const queueInsert = (row: NormalizedTransaction, status: typeof row.status | 'review') => {
		const tx = buildTxInsert(row, account.id, upload.id, locals.user!.id, status);
		toInsert.push(tx);
		if (row.security) securitiesToInsert.push(buildSecurityInsert(tx.id, row.security));
	};

	// Multiset match over the whole file: each existing row is claimed by at most one file row,
	// so identical same-day twins are kept distinct (see classifyBatch in dedup.ts).
	const classified = await classifyBatch(rows, account.id);

	for (const [i, row] of rows.entries()) {
		const dedup = classified[i];

		if (dedup.action === 'insert') {
			queueInsert(row, row.status);
			importedCount++;
		} else if (dedup.action === 'review') {
			queueInsert(row, 'review');
			flaggedCount++;
		} else if (dedup.action === 'update_status' && dedup.existingId) {
			await applyStatusUpdate(dedup.existingId, row);
			if (dedup.enrichment) {
				await applyEnrichmentUpdate(dedup.existingId, dedup.enrichment, locals.user.id);
				enrichmentUpdatesCount++;
			}
			statusUpdatesCount++;
			updatedIds.push({ id: dedup.existingId, change: 'status' });
		} else if (dedup.action === 'update_desc' && dedup.existingId) {
			await applyDescUpdate(dedup.existingId, row);
			if (dedup.enrichment) {
				await applyEnrichmentUpdate(dedup.existingId, dedup.enrichment, locals.user.id);
				enrichmentUpdatesCount++;
			}
			statusUpdatesCount++;
			updatedIds.push({ id: dedup.existingId, change: 'desc' });
		} else if (dedup.action === 'update_enrichment' && dedup.existingId && dedup.enrichment) {
			await applyEnrichmentUpdate(dedup.existingId, dedup.enrichment, locals.user.id);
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
	// inserts so the derivation sees every row of this file.
	if (currentBalance !== null && Number.isFinite(currentBalance)) {
		await anchorBalance(account.id, currentBalance, balanceAsOf, locals.user.id);
	}

	// Save confirmed column mappings to workspace so future uploads are pre-confirmed
	if (columnOverrides) {
		const toSave = [
			columnOverrides.categoryColumn
				? { key: 'category', label: columnOverrides.categoryColumn }
				: null,
			columnOverrides.cityColumn ? { key: 'city', label: columnOverrides.cityColumn } : null,
			columnOverrides.notesColumn ? { key: 'notes', label: columnOverrides.notesColumn } : null
		].filter(Boolean) as Array<{ key: string; label: string }>;

		for (const { key, label } of toSave) {
			await db
				.insert(csvColumnMappings)
				.values({
					workspaceId: account.workspaceId,
					columnKey: key,
					columnLabel: label,
					sortOrder: 0,
					enabled: true
				})
				.onConflictDoUpdate({
					target: [csvColumnMappings.workspaceId, csvColumnMappings.columnKey],
					set: { columnLabel: label, enabled: true }
				});
		}
	}

	// Mark account as active and refresh balance
	await db.update(bankAccounts).set({ status: 'active' }).where(eq(bankAccounts.id, account.id));

	await refreshCurrentBalance(account.id);

	// Detect and insert new categories + cost groups from the CSV
	const newCategories = await upsertNewCategories(rows, account.workspaceId);
	const newCostGroups = await upsertNewCostGroups(rows, account.workspaceId);

	// Transfer auto-detection (scoped to the new rows, plus pending rows this file settled: only
	// posted rows can be linked) and cross-currency conversion detection. Conversions rescan ALL unresolved foreign anchors in the workspace —
	// not just this batch — so a re-upload or a late-arriving EUR funder still links.
	// Exact-timestamp FX pairing runs first so it claims both legs (either direction)
	// before the looser anchor rescan handles only cross-bank / off-timestamp leftovers.
	const fxPairs = await detectFxPairs(account.workspaceId);
	const settledIds = updatedIds.filter((u) => u.change === 'status').map((u) => u.id);
	const [unresolvedTransfers, rescanConversions] = await Promise.all([
		detectAndLinkTransfers([...insertedIds, ...settledIds], accessibleIds, locals.user.id),
		rescanWorkspaceConversions(account.workspaceId)
	]);
	const detectedConversions = [...fxPairs, ...rescanConversions];

	// Recurring inflow streams (#91): after transfers have linked, an unlinked inflow that recurs
	// (a payslip, a member's monthly contribution) is suggested for the user to classify.
	// Confirmed streams apply to the new rows first (a payslip becomes income before AI tagging).
	await applyConfirmedStreams(account.id, [...insertedIds, ...settledIds], locals.user.id);
	const pendingStreams = await refreshStreamSuggestions(account.workspaceId);

	// AI auto-tag uncategorised transactions (gracefully skips if no API key)
	const aiTagResult = await autoTagUpload(upload.id, account.workspaceId);

	return json({
		uploadId: upload.id,
		imported: importedCount,
		flagged: flaggedCount,
		statusUpdates: statusUpdatesCount,
		enrichmentUpdates: enrichmentUpdatesCount,
		duplicates: duplicateCount,
		unresolvedTransfers,
		detectedConversions,
		newCategories,
		newCostGroups,
		pendingStreams,
		aiTagged: aiTagResult.tagged
	});
};

import { CATEGORY_PALETTE } from '$lib/constants/colors.js';
import { DEFAULT_CATEGORY_KIND } from '$lib/constants/categories.js';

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
	status: 'pending' | 'posted' | 'review' | 'reverted'
): typeof transactions.$inferInsert & { id: string } {
	return {
		id: crypto.randomUUID(), // set here so the row's security can reference it
		externalId: row.externalId ?? null,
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
		syncSource: 'csv_upload'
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

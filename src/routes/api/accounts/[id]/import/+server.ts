import { error, json } from '@sveltejs/kit';
import { and, eq, isNull } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '$lib/server/db/index.js';
import { bankAccounts, csvColumnMappings } from '$lib/server/db/schema.js';
import { uploadAndParse, type ColumnOverrides } from '$lib/server/parsers/index.js';
import { getAccessibleAccountIds } from '$lib/server/db/access.js';
import { ingestRows } from '$lib/server/import/ingest.js';

// ─── POST /api/accounts/[id]/import ───────────────────────────────────────────
// Parse a file, then hand the rows to the shared import core (server/import/ingest.ts).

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

	const result = await ingestRows({
		account,
		rows,
		skippedCount,
		userId: locals.user.id,
		accessibleIds,
		source: 'file',
		label: file.name,
		bankProfileId: account.bankProfileId ?? resolvedProfileId,
		balance:
			currentBalance !== null && Number.isFinite(currentBalance)
				? { amount: currentBalance, asOf: balanceAsOf }
				: null
	});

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

	return json(result);
};

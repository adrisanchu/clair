import { and, eq, gt, inArray, isNull, isNotNull, ne, desc, sql } from 'drizzle-orm';
import { db } from '$lib/server/db/index.js';
import {
	bankAccounts,
	categories,
	transactions,
	transactionSecurities
} from '$lib/server/db/schema.js';
import { untaggedWhere } from '$lib/server/db/queries.js';
import { isAiAvailable, tagBatch, type TagItem, type TagResult } from './tagger.js';
import { CONFIDENCE_LOW, TAG_BATCH_SIZE } from '$lib/constants/ai.js';
import { effectiveKind } from '$lib/constants/categories.js';
import { PERSON_TO_PERSON_PATTERN } from '$lib/constants/transfers.js';

type AbortReason = 'unconfigured' | 'api_error';

export interface TagRowsResult {
	tagged: number;
	skipped: number;
	/** Set when a batch's AI call failed — remaining rows were left untouched. */
	aborted?: AbortReason;
}

export interface AutoTagChunkResult extends TagRowsResult {
	processed: number;
	/** Keyset cursor for the next chunk; null when there is nothing left to process. */
	nextCursor: string | null;
}

// Columns needed to build a TagItem — shared by every candidate select.
const candidateColumns = {
	id: transactions.id,
	description: transactions.description,
	amount: transactions.amount,
	currency: transactions.currency,
	notes: transactions.notes,
	creditorName: transactions.creditorName,
	debtorName: transactions.debtorName,
	// A trade or dividend (broker rows only).
	hasSecurity: sql<boolean>`EXISTS (SELECT 1 FROM ${transactionSecurities} WHERE ${transactionSecurities.transactionId} = ${transactions.id})`
};

type CandidateRow = {
	id: string;
	description: string;
	amount: string;
	currency: string;
	notes: string | null;
	creditorName: string | null;
	debtorName: string | null;
	hasSecurity: boolean;
};

function toTagItem(tx: CandidateRow): TagItem {
	return {
		id: tx.id,
		description: tx.description,
		amount: parseFloat(tx.amount),
		currency: tx.currency,
		notes: tx.notes,
		counterparty: tx.creditorName ?? tx.debtorName
	};
}

/**
 * Auto-tags uncategorised transactions from a specific CSV upload.
 * Only processes rows matching `untaggedWhere` — so a row that already carries any
 * category value (human, bank-file, or a previous AI guess) is never re-tagged.
 *
 * Returns { tagged, skipped } counts. Gracefully returns zeros when AI is unavailable.
 */
export async function autoTagUpload(
	csvUploadId: string,
	workspaceId: string
): Promise<{ tagged: number; skipped: number }> {
	if (!isAiAvailable()) return { tagged: 0, skipped: 0 };

	try {
		const rows = await db
			.select(candidateColumns)
			.from(transactions)
			.where(
				and(
					eq(transactions.csvUploadId, csvUploadId),
					...untaggedWhere({ freshOnly: false }),
					// A row flagged for review is a possible duplicate: tag it once the user keeps it.
					ne(transactions.status, 'review')
				)
			);

		console.info(`[AI] autoTagUpload: upload=${csvUploadId} uncategorised=${rows.length}`);
		const { tagged, skipped } = await tagRows(rows, workspaceId);
		return { tagged, skipped };
	} catch (err) {
		console.error('[AI] autoTagUpload failed — import still succeeded:', err);
		return { tagged: 0, skipped: 0 };
	}
}

/**
 * Tags one chunk (≤ TAG_BATCH_SIZE) of already-stored untagged transactions, for the
 * in-app "auto-tag" flow. The client drives the loop chunk by chunk with the returned
 * keyset cursor, so each request stays well under serverless timeouts and the loop
 * always terminates — even when skipped rows remain uncategorised.
 *
 * `includeAttempted: false` limits to rows the AI has never answered for (passive CTA);
 * `true` also retries rows previously skipped as low-confidence (manual button).
 */
export async function autoTagChunk(opts: {
	accountIds: string[];
	workspaceId: string;
	cursor: string | null;
	includeAttempted: boolean;
}): Promise<AutoTagChunkResult> {
	const { accountIds, workspaceId, cursor, includeAttempted } = opts;
	if (accountIds.length === 0) return { processed: 0, tagged: 0, skipped: 0, nextCursor: null };

	const rows = await db
		.select(candidateColumns)
		.from(transactions)
		.where(
			and(
				inArray(transactions.bankAccountId, accountIds),
				...untaggedWhere({ freshOnly: !includeAttempted }),
				cursor ? gt(transactions.id, cursor) : undefined
			)
		)
		.orderBy(transactions.id)
		.limit(TAG_BATCH_SIZE);

	if (rows.length === 0) return { processed: 0, tagged: 0, skipped: 0, nextCursor: null };

	const result = await tagRows(rows, workspaceId);
	if (result.aborted) return { ...result, processed: 0, nextCursor: cursor };
	return {
		...result,
		processed: rows.length,
		nextCursor: rows.length < TAG_BATCH_SIZE ? null : rows[rows.length - 1].id
	};
}

/**
 * Untagged counts for the given accounts: `total` (every candidate) and `fresh`
 * (never answered by the AI — what the passive CTA offers).
 */
export async function countUntagged(
	accountIds: string[]
): Promise<{ total: number; fresh: number }> {
	if (accountIds.length === 0) return { total: 0, fresh: 0 };

	const [row] = await db
		.select({
			total: sql<number>`COUNT(*)::int`,
			fresh: sql<number>`COUNT(*) FILTER (WHERE ${transactions.aiTagAttemptedAt} IS NULL)::int`
		})
		.from(transactions)
		.where(
			and(inArray(transactions.bankAccountId, accountIds), ...untaggedWhere({ freshOnly: false }))
		);

	return { total: row?.total ?? 0, fresh: row?.fresh ?? 0 };
}

/**
 * Shared tagging engine: sends rows to the AI in TAG_BATCH_SIZE batches and persists
 * results. Writes are guarded so a category set by the user (or anything else) between
 * select and write is never overwritten. Every row in a batch the model answered gets
 * `aiTagAttemptedAt`; a failed batch aborts the run and leaves its rows untouched.
 */
async function tagRows(rows: CandidateRow[], workspaceId: string): Promise<TagRowsResult> {
	if (rows.length === 0) return { tagged: 0, skipped: 0 };

	// Load workspace categories with their effective kind (it tells the model how each one
	// counts — e.g. a fund purchase belongs in an investment category, not an expense).
	const workspaceCategories = await db
		.select({
			id: categories.id,
			name: categories.name,
			parentId: categories.parentId,
			kind: categories.kind
		})
		.from(categories)
		.where(eq(categories.workspaceId, workspaceId));

	const byId = new Map(workspaceCategories.map((c) => [c.id, c]));
	const categoryOptions = workspaceCategories.map((c) => ({
		name: c.name,
		kind: effectiveKind(c, c.parentId ? byId.get(c.parentId) : null)
	}));
	console.info(`[AI] tagRows: workspace=${workspaceId} categories=${categoryOptions.length}`);
	if (categoryOptions.length === 0) return { tagged: 0, skipped: rows.length };

	// Build few-shot examples from recent user corrections
	const fewShot = await buildFewShotExamples(workspaceId);

	let tagged = 0;
	let skipped = 0;

	// Process in batches
	for (let i = 0; i < rows.length; i += TAG_BATCH_SIZE) {
		const batch = rows.slice(i, i + TAG_BATCH_SIZE);

		console.info(`[AI] tagBatch: sending batch of ${batch.length} transactions`);
		const outcome = await tagBatch(batch.map(toTagItem), categoryOptions, fewShot);
		if (!outcome.ok) {
			console.warn(
				`[AI] tagBatch: aborted (${outcome.reason}) — ${rows.length - i} rows left untouched`
			);
			return { tagged, skipped, aborted: outcome.reason };
		}
		console.info(`[AI] tagBatch: received ${outcome.results.length} results`);
		const resultMap = new Map<string, TagResult>(outcome.results.map((r) => [r.id, r]));

		await db.transaction(async (tx) => {
			for (const row of batch) {
				const result = resultMap.get(row.id);
				if (!result || result.confidence < CONFIDENCE_LOW) {
					skipped++;
					continue;
				}

				// A payment to or from another person is real spending or income, and a trade or
				// dividend has no other leg in Clair. Flagging either as a transfer would drop it
				// from every report.
				const isTransfer =
					result.isTransfer && !row.hasSecurity && !PERSON_TO_PERSON_PATTERN.test(row.description);

				const updated = await tx
					.update(transactions)
					.set({
						categoryAI: result.category,
						categoryConfidence: result.confidence.toFixed(3),
						...(isTransfer ? { isTransfer: true } : {})
					})
					.where(
						and(
							eq(transactions.id, row.id),
							isNull(transactions.categoryOverride),
							isNull(transactions.category),
							isNull(transactions.categoryAI)
						)
					)
					.returning({ id: transactions.id });
				if (updated.length > 0) tagged++;
				else skipped++;
			}

			await tx
				.update(transactions)
				.set({ aiTagAttemptedAt: new Date() })
				.where(
					inArray(
						transactions.id,
						batch.map((r) => r.id)
					)
				);
		});
	}

	return { tagged, skipped };
}

/**
 * Builds a few-shot prompt string from recent user category corrections.
 * Uses transactions where `categoryOverride` is set — these represent
 * human corrections that improve future AI tagging accuracy.
 */
async function buildFewShotExamples(workspaceId: string): Promise<string> {
	// Get recent corrections by joining through bank accounts to filter by workspace
	const corrections = await db
		.select({
			description: transactions.description,
			amount: transactions.amount,
			categoryOverride: transactions.categoryOverride
		})
		.from(transactions)
		.innerJoin(bankAccounts, eq(transactions.bankAccountId, bankAccounts.id))
		.where(and(eq(bankAccounts.workspaceId, workspaceId), isNotNull(transactions.categoryOverride)))
		.orderBy(desc(transactions.accountingDate))
		.limit(20);

	if (corrections.length === 0) return '';

	return corrections
		.map((c) => `"${c.description}" (${c.amount}) → ${c.categoryOverride}`)
		.join('\n');
}

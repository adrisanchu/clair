/**
 * Recurring inflow streams (#91) — the DB side of `recurring-streams.ts`.
 *
 * `refreshStreamSuggestions` runs after transfer detection on every import, so real transfers
 * have linked first: only inflows still without a counterpart are candidates. It saves what it
 * finds as `suggested` streams and never overwrites a stream the user has decided on.
 */
import { and, eq, gt, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import { db } from './db/index.js';
import { bankAccounts, recurringStreams, transactions, workspaceMembers } from './db/schema.js';
import { authUser } from './db/auth.schema.js';
import { effectiveKindSql } from './db/queries.js';
import { detectRecurringStreams, streamKey, type StreamRow } from './recurring-streams.js';
import type { StreamKind } from '$lib/constants/recurring.js';

/**
 * Inflows that could belong to a stream: posted, not an opening balance, without a transfer or
 * conversion counterpart, and not already counted as income (an orphan "transfer", or a row with
 * no income-kind category).
 */
async function loadCandidates(workspaceId: string): Promise<StreamRow[]> {
	const rows = await db
		.select({
			id: transactions.id,
			bankAccountId: transactions.bankAccountId,
			accountingDate: transactions.accountingDate,
			amount: transactions.amount,
			currency: transactions.currency,
			description: transactions.description,
			debtorName: transactions.debtorName,
			creditorName: transactions.creditorName
		})
		.from(transactions)
		.innerJoin(bankAccounts, eq(transactions.bankAccountId, bankAccounts.id))
		.where(
			and(
				eq(bankAccounts.workspaceId, workspaceId),
				isNull(bankAccounts.deletedAt),
				eq(transactions.status, 'posted'),
				eq(transactions.isOpeningBalance, false),
				isNull(transactions.transferCounterpartId),
				isNull(transactions.conversionCounterpartId),
				gt(sql`${transactions.amount}::numeric`, sql`0`),
				sql`(${transactions.isTransfer} OR ${effectiveKindSql} <> 'income')`
			)
		);
	return rows.map((r) => ({
		id: r.id,
		bankAccountId: r.bankAccountId,
		accountingDate: r.accountingDate,
		amount: parseFloat(r.amount),
		currency: r.currency,
		description: r.description,
		counterparty: r.debtorName ?? r.creditorName ?? null
	}));
}

async function loadMemberNames(workspaceId: string): Promise<string[]> {
	const users = await db
		.select({ name: authUser.name })
		.from(workspaceMembers)
		.innerJoin(authUser, eq(authUser.id, workspaceMembers.userId))
		.where(eq(workspaceMembers.workspaceId, workspaceId));
	return users.map((u) => u.name).filter(Boolean);
}

/**
 * Detects the workspace's recurring inflow streams and saves them as suggestions. Stats of a
 * suggested stream are refreshed; a suggested stream that no longer qualifies (its rows were
 * linked or categorised since) is removed. Confirmed and rejected streams are left alone.
 * Returns how many streams are waiting for a decision.
 */
export async function refreshStreamSuggestions(workspaceId: string): Promise<number> {
	const [rows, memberNames] = await Promise.all([
		loadCandidates(workspaceId),
		loadMemberNames(workspaceId)
	]);
	const detected = detectRecurringStreams(rows, { memberNames });

	await db.transaction(async (tx) => {
		for (const s of detected) {
			await tx
				.insert(recurringStreams)
				.values({
					workspaceId,
					bankAccountId: s.bankAccountId,
					matchKey: s.matchKey,
					label: s.label,
					kind: s.suggestedKind,
					cadence: s.cadence,
					occurrences: s.occurrences,
					medianAmount: s.medianAmount.toFixed(4),
					currency: s.currency,
					dayOfMonth: s.dayOfMonth,
					firstSeen: s.firstSeen,
					lastSeen: s.lastSeen
				})
				.onConflictDoUpdate({
					target: [recurringStreams.bankAccountId, recurringStreams.matchKey],
					// Only a suggestion is refreshed; a decided stream keeps its numbers and choice.
					setWhere: eq(recurringStreams.status, 'suggested'),
					set: {
						label: s.label,
						kind: s.suggestedKind,
						cadence: s.cadence,
						occurrences: s.occurrences,
						medianAmount: s.medianAmount.toFixed(4),
						dayOfMonth: s.dayOfMonth,
						firstSeen: s.firstSeen,
						lastSeen: s.lastSeen,
						updatedAt: new Date()
					}
				});
		}

		// Unit separator: Postgres text can't hold NUL.
		const keep = detected.map((s) => `${s.bankAccountId}\u001f${s.matchKey}`);
		await tx
			.delete(recurringStreams)
			.where(
				and(
					eq(recurringStreams.workspaceId, workspaceId),
					eq(recurringStreams.status, 'suggested'),
					keep.length > 0
						? notInArray(
								sql`${recurringStreams.bankAccountId} || chr(31) || ${recurringStreams.matchKey}`,
								keep
							)
						: undefined
				)
			);
	});

	const [{ n }] = await db
		.select({ n: sql<number>`count(*)::int` })
		.from(recurringStreams)
		.where(
			and(eq(recurringStreams.workspaceId, workspaceId), eq(recurringStreams.status, 'suggested'))
		);
	return n;
}

/** Suggested streams on the given accounts, biggest first. */
export async function listStreamSuggestions(accountIds: string[]) {
	if (accountIds.length === 0) return [];
	return db
		.select({
			id: recurringStreams.id,
			bankAccountId: recurringStreams.bankAccountId,
			accountName: bankAccounts.displayName,
			label: recurringStreams.label,
			kind: recurringStreams.kind,
			cadence: recurringStreams.cadence,
			occurrences: recurringStreams.occurrences,
			medianAmount: recurringStreams.medianAmount,
			currency: recurringStreams.currency,
			dayOfMonth: recurringStreams.dayOfMonth,
			firstSeen: recurringStreams.firstSeen,
			lastSeen: recurringStreams.lastSeen
		})
		.from(recurringStreams)
		.innerJoin(bankAccounts, eq(recurringStreams.bankAccountId, bankAccounts.id))
		.where(
			and(
				inArray(recurringStreams.bankAccountId, accountIds),
				eq(recurringStreams.status, 'suggested')
			)
		)
		.orderBy(sql`${recurringStreams.medianAmount} DESC`);
}

export type StreamDecision =
	| { decision: 'income'; categoryLabel: string }
	| { decision: 'transfer' }
	| { decision: 'reject' };

/**
 * Inflows of an account that belong to a stream: same key, posted, not an opening balance, and
 * not a linked transfer or conversion leg (those stay as the user or the matcher linked them).
 */
async function streamRows(bankAccountId: string, matchKey: string, onlyIds?: string[]) {
	if (onlyIds && onlyIds.length === 0) return [];
	const rows = await db
		.select({
			id: transactions.id,
			description: transactions.description,
			debtorName: transactions.debtorName,
			creditorName: transactions.creditorName,
			categoryOverride: transactions.categoryOverride
		})
		.from(transactions)
		.where(
			and(
				eq(transactions.bankAccountId, bankAccountId),
				onlyIds ? inArray(transactions.id, onlyIds) : undefined,
				eq(transactions.status, 'posted'),
				eq(transactions.isOpeningBalance, false),
				isNull(transactions.transferCounterpartId),
				isNull(transactions.conversionCounterpartId),
				gt(sql`${transactions.amount}::numeric`, sql`0`)
			)
		);
	return rows.filter(
		(r) =>
			streamKey({ description: r.description, counterparty: r.debtorName ?? r.creditorName }) ===
			matchKey
	);
}

/**
 * Writes a confirmed stream's meaning onto its rows. Income: not a transfer, and the stream's
 * category where the user hasn't set one. Transfer: a movement, out of every report.
 * Returns how many rows changed.
 */
async function applyStream(
	stream: {
		bankAccountId: string;
		matchKey: string;
		kind: StreamKind | null;
		categoryLabel: string | null;
	},
	userId: string,
	onlyIds?: string[]
): Promise<number> {
	const rows = await streamRows(stream.bankAccountId, stream.matchKey, onlyIds);
	if (rows.length === 0 || !stream.kind) return 0;
	const ids = rows.map((r) => r.id);
	const now = new Date();

	if (stream.kind === 'transfer') {
		await db
			.update(transactions)
			.set({ isTransfer: true, updatedAt: now })
			.where(inArray(transactions.id, ids));
		return ids.length;
	}

	await db
		.update(transactions)
		.set({ isTransfer: false, updatedAt: now })
		.where(inArray(transactions.id, ids));
	const uncategorised = rows.filter((r) => r.categoryOverride === null).map((r) => r.id);
	if (stream.categoryLabel && uncategorised.length > 0) {
		await db
			.update(transactions)
			.set({ categoryOverride: stream.categoryLabel, categoryOverrideById: userId })
			// Guarded like auto-tag: a category the user set meanwhile is never overwritten.
			.where(and(inArray(transactions.id, uncategorised), isNull(transactions.categoryOverride)));
	}
	return ids.length;
}

/** Records the user's decision on a stream and applies it to the stream's rows. */
export async function decideStream(
	streamId: string,
	decision: StreamDecision,
	userId: string
): Promise<{ applied: number }> {
	const kind: StreamKind | null = decision.decision === 'reject' ? null : decision.decision;
	const [stream] = await db
		.update(recurringStreams)
		.set({
			status: decision.decision === 'reject' ? 'rejected' : 'confirmed',
			kind,
			categoryLabel: decision.decision === 'income' ? decision.categoryLabel : null,
			decidedById: userId,
			decidedAt: new Date(),
			updatedAt: new Date()
		})
		.where(eq(recurringStreams.id, streamId))
		.returning();
	if (!stream || decision.decision === 'reject') return { applied: 0 };
	return { applied: await applyStream(stream, userId) };
}

/** Applies the account's confirmed streams to newly imported rows. Returns how many changed. */
export async function applyConfirmedStreams(
	bankAccountId: string,
	newIds: string[],
	userId: string
): Promise<number> {
	if (newIds.length === 0) return 0;
	const streams = await db
		.select()
		.from(recurringStreams)
		.where(
			and(
				eq(recurringStreams.bankAccountId, bankAccountId),
				eq(recurringStreams.status, 'confirmed')
			)
		);
	let changed = 0;
	for (const stream of streams) changed += await applyStream(stream, userId, newIds);
	return changed;
}

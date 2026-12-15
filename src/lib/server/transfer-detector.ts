import { aliasedTable, and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { addDays, subDays } from 'date-fns';
import { db } from './db/index.js';
import { bankAccounts, transactions } from './db/schema.js';
import {
	matchTransfers,
	scoreCandidates,
	type MatchLeg,
	type MatchReason,
	type PastLink,
	type ScoredPair
} from './transfer-matcher.js';
import { TRANSFER_AUTO_WINDOW_DAYS } from '$lib/constants/transfers.js';

function toDateStr(d: Date): string {
	return d.toISOString().split('T')[0];
}

export interface TransferCandidate {
	id: string;
	accountingDate: Date;
	amount: number;
	description: string;
	bankAccountId: string;
	accountName: string;
	daysDiff: number;
	/** Why this one is a likely counterpart, strongest evidence first. */
	reasons: MatchReason[];
}

export interface TransferMatch {
	sourceId: string;
	sourceDescription: string;
	sourceAmount: number;
	sourceDate: Date;
	sourceAccountName: string;
	candidateId: string | null; // null = no auto-link found
	candidates: TransferCandidate[]; // the linked one, or the open options (best first; may be empty)
}

/** Columns that make up a MatchLeg. */
const matchLegColumns = {
	id: transactions.id,
	bankAccountId: transactions.bankAccountId,
	accountName: bankAccounts.displayName,
	institutionName: bankAccounts.institutionName,
	accountType: bankAccounts.accountType,
	ibanLast4: bankAccounts.ibanLast4,
	accountingDate: transactions.accountingDate,
	valueDate: transactions.valueDate,
	amount: transactions.amount,
	currency: transactions.currency,
	description: transactions.description,
	notes: transactions.notes,
	counterpartyIbanLast4: transactions.counterpartyIbanLast4,
	isTransfer: transactions.isTransfer
};

function toMatchLeg(row: Omit<MatchLeg, 'amount'> & { amount: string }): MatchLeg {
	return { ...row, amount: parseFloat(row.amount) };
}

/** Every settled transfer between the given accounts, as evidence for new matches. */
async function loadPastLinks(accessibleAccountIds: string[]): Promise<PastLink[]> {
	if (accessibleAccountIds.length === 0) return [];
	const counterpart = aliasedTable(transactions, 'counterpart');
	return db
		.select({
			outAccountId: transactions.bankAccountId,
			outDescription: transactions.description,
			inAccountId: counterpart.bankAccountId,
			inDescription: counterpart.description
		})
		.from(transactions)
		.innerJoin(counterpart, eq(transactions.transferCounterpartId, counterpart.id))
		.where(
			and(
				inArray(transactions.bankAccountId, accessibleAccountIds),
				inArray(counterpart.bankAccountId, accessibleAccountIds),
				sql`${transactions.amount}::numeric < 0`
			)
		);
}

/**
 * Finds the other side of every transfer the given new transactions take part in, links the
 * clear ones and returns the rest for the user to decide. The rules live in transfer-matcher.ts.
 *
 * The new rows don't have to be flagged as transfers themselves: a flagged row imported earlier
 * also finds its counterpart when that arrives later.
 *
 * Returns one entry per linked pair, one per new transaction with open options, and one (with no
 * candidates) per new flagged transfer that matches nothing.
 */
export async function detectAndLinkTransfers(
	newTransactionIds: string[],
	accessibleAccountIds: string[],
	linkedById: string
): Promise<TransferMatch[]> {
	if (newTransactionIds.length === 0 || accessibleAccountIds.length === 0) return [];

	const [range] = await db
		.select({
			from: sql<string>`MIN(${transactions.accountingDate})::date::text`,
			to: sql<string>`MAX(${transactions.accountingDate})::date::text`
		})
		.from(transactions)
		.where(inArray(transactions.id, newTransactionIds));
	if (!range?.from || !range.to) return [];

	const from = toDateStr(subDays(new Date(range.from), TRANSFER_AUTO_WINDOW_DAYS));
	const to = toDateStr(addDays(new Date(range.to), TRANSFER_AUTO_WINDOW_DAYS));

	const [rows, pastLinks] = await Promise.all([
		db
			.select(matchLegColumns)
			.from(transactions)
			.innerJoin(bankAccounts, eq(transactions.bankAccountId, bankAccounts.id))
			.where(
				and(
					inArray(transactions.bankAccountId, accessibleAccountIds),
					eq(transactions.status, 'posted'),
					eq(transactions.isOpeningBalance, false),
					isNull(transactions.transferCounterpartId),
					isNull(transactions.conversionCounterpartId),
					sql`${transactions.accountingDate}::date BETWEEN ${from}::date AND ${to}::date`
				)
			),
		loadPastLinks(accessibleAccountIds)
	]);

	const legs = rows.map(toMatchLeg);
	const byId = new Map(legs.map((l) => [l.id, l]));
	const newIds = new Set(newTransactionIds);
	const { links, suggestions } = matchTransfers(legs, newIds, pastLinks);

	const toMatch = (sourceId: string, pairs: ScoredPair[], linked: boolean): TransferMatch => {
		const source = byId.get(sourceId)!;
		const candidates = pairs.map((p) => {
			const leg = byId.get(p.outId === sourceId ? p.inId : p.outId)!;
			return {
				id: leg.id,
				accountingDate: leg.accountingDate,
				amount: leg.amount,
				description: leg.description,
				bankAccountId: leg.bankAccountId,
				accountName: leg.accountName,
				daysDiff: p.daysDiff,
				reasons: p.reasons
			};
		});
		return {
			sourceId,
			sourceDescription: source.description,
			sourceAmount: source.amount,
			sourceDate: source.accountingDate,
			sourceAccountName: source.accountName,
			candidateId: linked ? candidates[0].id : null,
			candidates
		};
	};

	const results: TransferMatch[] = [];
	const handled = new Set<string>();

	for (const pair of links) {
		await linkPair(pair.outId, pair.inId, linkedById);
		results.push(toMatch(newIds.has(pair.outId) ? pair.outId : pair.inId, [pair], true));
		handled.add(pair.outId).add(pair.inId);
	}
	for (const [sourceId, pairs] of suggestions) {
		results.push(toMatch(sourceId, pairs, false));
		handled.add(sourceId);
		for (const p of pairs) handled.add(p.outId).add(p.inId);
	}
	for (const leg of legs) {
		if (newIds.has(leg.id) && leg.isTransfer && !handled.has(leg.id))
			results.push(toMatch(leg.id, [], false));
	}

	return results;
}

/** Scores same-currency candidates for `sourceId`, to order the manual pairing dialog. */
export async function scoreTransferCandidates(
	accessibleAccountIds: string[],
	sourceId: string,
	candidateIds: string[]
): Promise<Map<string, number>> {
	if (candidateIds.length < 2) return new Map();
	const [rows, pastLinks] = await Promise.all([
		db
			.select(matchLegColumns)
			.from(transactions)
			.innerJoin(bankAccounts, eq(transactions.bankAccountId, bankAccounts.id))
			.where(
				and(
					inArray(transactions.id, [sourceId, ...candidateIds]),
					inArray(transactions.bankAccountId, accessibleAccountIds)
				)
			),
		loadPastLinks(accessibleAccountIds)
	]);
	const legs = rows.map(toMatchLeg);
	const source = legs.find((l) => l.id === sourceId);
	if (!source) return new Map();
	return scoreCandidates(
		source,
		legs.filter((l) => l.id !== sourceId),
		pastLinks
	);
}

export async function linkPair(idA: string, idB: string, linkedById: string): Promise<void> {
	const now = new Date();
	await Promise.all([
		db
			.update(transactions)
			.set({
				isTransfer: true,
				transferCounterpartId: idB,
				transferLinkedById: linkedById,
				transferLinkedAt: now
			})
			.where(eq(transactions.id, idA)),
		db
			.update(transactions)
			.set({
				isTransfer: true,
				transferCounterpartId: idA,
				transferLinkedById: linkedById,
				transferLinkedAt: now
			})
			.where(eq(transactions.id, idB))
	]);
}

export async function unlinkPair(idA: string): Promise<void> {
	const tx = await db.query.transactions.findFirst({
		where: eq(transactions.id, idA),
		columns: { transferCounterpartId: true }
	});
	if (!tx?.transferCounterpartId) return;

	await Promise.all([
		db
			.update(transactions)
			.set({
				isTransfer: false,
				transferCounterpartId: null,
				transferLinkedById: null,
				transferLinkedAt: null
			})
			.where(eq(transactions.id, idA)),
		db
			.update(transactions)
			.set({
				isTransfer: false,
				transferCounterpartId: null,
				transferLinkedById: null,
				transferLinkedAt: null
			})
			.where(eq(transactions.id, tx.transferCounterpartId))
	]);
}

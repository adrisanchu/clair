/**
 * Transaction links (reimbursements and refunds) — the DB side of $lib/links.ts.
 *
 * A link relates an inflow (`from`) to an outflow (`to`) it pays back, in full or in part, in the
 * same account or another, any currency. Unlike a transfer it doesn't need mirrored amounts, and it
 * changes what the expense counts for in reports (its net), never a balance.
 */
import { aliasedTable, and, eq, ilike, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { db } from './db/index.js';
import { bankAccounts, transactionLinks, transactions, workspaces } from './db/schema.js';
import { PRIMARY_CURRENCY } from '$lib/currencies.js';
import { allocationEur, netEur, planLink, type LinkLeg } from '$lib/links.js';
import { HOUSEHOLD, reportedEurSql } from './db/queries.js';
import { pairKey, rankLinkCandidates } from './link-ranking.js';

const fromTx = aliasedTable(transactions, 'from_tx');
const toTx = aliasedTable(transactions, 'to_tx');
import {
	LINK_CANDIDATES_LIMIT,
	LINK_SEARCH_WINDOW_DAYS,
	type LinkType
} from '$lib/constants/links.js';

export class LinkError extends Error {}

type TxRecord = typeof transactions.$inferSelect;

function leg(t: Pick<TxRecord, 'amount' | 'amountEur' | 'currency'>): LinkLeg {
	const amount = parseFloat(t.amount);
	const eur =
		t.currency === PRIMARY_CURRENCY ? amount : t.amountEur !== null ? parseFloat(t.amountEur) : NaN;
	return { amount, eur };
}

/** Loads rows the user can see in full; throws when one is missing or not accessible. */
async function loadRows(ids: string[], accessibleIds: string[]) {
	const rows = await db
		.select({ tx: transactions, workspaceId: bankAccounts.workspaceId })
		.from(transactions)
		.innerJoin(bankAccounts, eq(transactions.bankAccountId, bankAccounts.id))
		.where(inArray(transactions.id, ids));
	if (rows.length !== ids.length || rows.some((r) => !accessibleIds.includes(r.tx.bankAccountId)))
		throw new LinkError('Transaction not found');
	return rows;
}

/** Why a row can't take part in a link, or null. */
function notLinkable(t: TxRecord): string | null {
	if (t.isOpeningBalance) return 'Opening balances can’t be linked';
	if (t.status !== 'posted') return 'Only posted transactions can be linked';
	if (t.transferCounterpartId) return 'This is a transfer between your accounts; unlink it first';
	if (t.conversionCounterpartId) return 'This is a currency conversion; unlink it first';
	if (Number.isNaN(leg(t).eur)) return 'This transaction has no EUR value yet';
	return null;
}

/**
 * Links two transactions. The direction comes from the signs: the inflow pays back the outflow.
 * `amount` is the part of the inflow given to this outflow, in the inflow's currency (null = all
 * of it). An inflow flagged as a transfer without a counterpart is really a payback, so its flag
 * is cleared.
 */
export async function createLink(args: {
	aId: string;
	bId: string;
	type: LinkType;
	amount: number | null;
	userId: string;
	accessibleIds: string[];
}): Promise<typeof transactionLinks.$inferSelect & { leftoverEur: number }> {
	if (args.aId === args.bId) throw new LinkError('A transaction can’t pay itself back');
	const rows = await loadRows([args.aId, args.bId], args.accessibleIds);
	if (rows[0].workspaceId !== rows[1].workspaceId) throw new LinkError('Transaction not found');
	for (const r of rows) {
		const why = notLinkable(r.tx);
		if (why) throw new LinkError(why);
	}
	const from = rows.find((r) => parseFloat(r.tx.amount) > 0)?.tx;
	const to = rows.find((r) => parseFloat(r.tx.amount) < 0)?.tx;
	if (!from || !to) throw new LinkError('Link money coming in to money going out');

	const existing = await db
		.select({ link: transactionLinks, from: transactions })
		.from(transactionLinks)
		.innerJoin(transactions, eq(transactions.id, transactionLinks.fromTxId))
		.where(or(eq(transactionLinks.fromTxId, from.id), eq(transactionLinks.toTxId, to.id)));
	if (existing.some((e) => e.link.fromTxId === from.id && e.link.toTxId === to.id))
		throw new LinkError('These two are already linked');

	const workspace = await db.query.workspaces.findFirst({
		where: eq(workspaces.id, rows[0].workspaceId),
		columns: { linkToleranceEur: true }
	});

	const amountOf = (a: string | null) => (a === null ? null : parseFloat(a));
	const plan = planLink({
		from: leg(from),
		to: leg(to),
		amount: args.amount,
		fromGiven: existing
			.filter((e) => e.link.fromTxId === from.id)
			.map((e) => amountOf(e.link.amount)),
		toReceivedEur: existing
			.filter((e) => e.link.toTxId === to.id)
			.reduce((t, e) => t + allocationEur(leg(e.from), amountOf(e.link.amount)), 0),
		toleranceEur: parseFloat(workspace?.linkToleranceEur ?? '0')
	});
	if ('error' in plan) throw new LinkError(plan.error);

	return db.transaction(async (tx) => {
		const [link] = await tx
			.insert(transactionLinks)
			.values({
				workspaceId: rows[0].workspaceId,
				fromTxId: from.id,
				toTxId: to.id,
				type: args.type,
				amount: plan.amount === null ? null : plan.amount.toFixed(4),
				createdById: args.userId
			})
			.returning();
		if (from.isTransfer && !from.transferCounterpartId)
			await tx
				.update(transactions)
				.set({ isTransfer: false, updatedAt: new Date() })
				.where(eq(transactions.id, from.id));
		return { ...link, leftoverEur: plan.leftoverEur };
	});
}

/** Deletes a link touching `txId`, if the user can see that transaction. */
export async function deleteLink(linkId: string, txId: string, accessibleIds: string[]) {
	await loadRows([txId], accessibleIds);
	const deleted = await db
		.delete(transactionLinks)
		.where(
			and(
				eq(transactionLinks.id, linkId),
				or(eq(transactionLinks.fromTxId, txId), eq(transactionLinks.toTxId, txId))
			)
		)
		.returning({ id: transactionLinks.id });
	if (deleted.length === 0) throw new LinkError('Link not found');
}

export interface LinkView {
	id: string;
	type: LinkType;
	/** 'received': the other row pays this one back. 'given': this row pays the other back. */
	direction: 'received' | 'given';
	/** The allocation, in the inflow's currency (null = all of it). */
	amount: number | null;
	allocationEur: number;
	other: {
		/** null when the other row is on an account this user can't see. */
		id: string | null;
		accountingDate: Date;
		description: string;
		amount: number;
		currency: string;
		accountName: string | null;
	};
}

/** Every link of a transaction, both directions, with the row's net EUR value. */
export async function listLinks(txId: string, accessibleIds: string[]) {
	const [{ tx }] = await loadRows([txId], accessibleIds);
	const links = await db
		.select()
		.from(transactionLinks)
		.where(or(eq(transactionLinks.fromTxId, txId), eq(transactionLinks.toTxId, txId)));
	const otherIds = links.map((l) => (l.fromTxId === txId ? l.toTxId : l.fromTxId));
	const others =
		otherIds.length > 0
			? await db
					.select({ tx: transactions, accountName: bankAccounts.displayName })
					.from(transactions)
					.innerJoin(bankAccounts, eq(transactions.bankAccountId, bankAccounts.id))
					.where(inArray(transactions.id, otherIds))
			: [];
	const byId = new Map(others.map((o) => [o.tx.id, o]));

	const views: LinkView[] = links.map((l) => {
		const given = l.fromTxId === txId;
		const other = byId.get(given ? l.toTxId : l.fromTxId)!;
		const fromRow = given ? tx : other.tx;
		const amount = l.amount === null ? null : parseFloat(l.amount);
		// The other side may sit on an account this user can't see (a member's private account):
		// its amount still nets this row, but nothing else about it is shown.
		const visible = accessibleIds.includes(other.tx.bankAccountId);
		return {
			id: l.id,
			type: l.type,
			direction: given ? 'given' : 'received',
			amount,
			allocationEur: allocationEur(leg(fromRow), amount),
			other: {
				id: visible ? other.tx.id : null,
				accountingDate: other.tx.accountingDate,
				description: visible ? other.tx.description : 'In an account you can’t see',
				amount: parseFloat(other.tx.amount),
				currency: other.tx.currency,
				accountName: visible ? other.accountName : null
			}
		};
	});

	const net = netEur(
		leg(tx),
		views
			.filter((v) => v.direction === 'received')
			.map((v) => ({ from: { amount: 1, eur: v.allocationEur }, amount: 1 })),
		views.filter((v) => v.direction === 'given').map((v) => ({ amount: v.amount }))
	);
	return { links: views, grossEur: leg(tx).eur, netEur: net };
}

export interface LinkCandidate {
	id: string;
	accountingDate: Date;
	description: string;
	amount: number;
	currency: string;
	accountName: string;
	daysDiff: number;
}

/** Rows scored per search; the picker shows the best LINK_CANDIDATES_LIMIT of them. */
const LINK_RANK_POOL = 1000;

/** EUR still open on a row: |net| while it keeps its sign, else 0 (fully settled). */
function openEur(amount: string, netEur: string | null): number {
	const a = parseFloat(amount);
	const net = netEur === null ? NaN : parseFloat(netEur);
	if (!Number.isFinite(net)) return Math.abs(a);
	return Math.sign(net) === Math.sign(a) ? Math.abs(net) : 0;
}

/**
 * Rows that could be linked to `txId`: the opposite sign, any account the user sees in full (the
 * same one included — a friend's Bizum often lands where the expense was paid), posted, not a
 * transfer or conversion leg, within LINK_SEARCH_WINDOW_DAYS, not already settled. `q` narrows by
 * description or notes. Ranked by `rankLinkCandidates` (amount fit, shared names, pairs linked
 * before), closest in time breaking ties.
 */
export async function queryLinkCandidates(
	txId: string,
	q: string,
	accessibleIds: string[]
): Promise<LinkCandidate[]> {
	const [{ tx, workspaceId }] = await loadRows([txId], accessibleIds);
	const sign = parseFloat(tx.amount) > 0 ? sql`< 0` : sql`> 0`;
	// The source's day, read in SQL: a raw Date in a sql`` template isn't serialised by the driver,
	// and formatting it in JS would shift it by the timezone.
	const sourceDay = sql`(SELECT s.accounting_date::date FROM "core"."transactions" s WHERE s.id = ${tx.id})`;
	const daysApart = sql`abs(${transactions.accountingDate}::date - ${sourceDay})`;
	const net = reportedEurSql(HOUSEHOLD);
	const term = q.trim();

	const [rows, [source], pastLinks, workspace] = await Promise.all([
		db
			.select({
				id: transactions.id,
				accountingDate: transactions.accountingDate,
				description: transactions.description,
				amount: transactions.amount,
				currency: transactions.currency,
				accountName: bankAccounts.displayName,
				daysDiff: sql<number>`${daysApart}`,
				netEur: sql<string | null>`${net}`
			})
			.from(transactions)
			.innerJoin(bankAccounts, eq(transactions.bankAccountId, bankAccounts.id))
			.where(
				and(
					inArray(transactions.bankAccountId, accessibleIds),
					ne(transactions.id, tx.id),
					eq(transactions.status, 'posted'),
					eq(transactions.isOpeningBalance, false),
					isNull(transactions.transferCounterpartId),
					isNull(transactions.conversionCounterpartId),
					sql`${transactions.amount}::numeric ${sign}`,
					sql`${daysApart} <= ${LINK_SEARCH_WINDOW_DAYS}`,
					term
						? or(
								ilike(transactions.description, `%${term}%`),
								ilike(transactions.notes, `%${term}%`)
							)
						: undefined
				)
			)
			.orderBy(daysApart)
			.limit(LINK_RANK_POOL),
		db
			.select({ netEur: sql<string | null>`${net}` })
			.from(transactions)
			.where(eq(transactions.id, tx.id)),
		// Pairs linked before in this workspace (payback description → expense description).
		db
			.select({ fromDesc: fromTx.description, toDesc: toTx.description })
			.from(transactionLinks)
			.innerJoin(fromTx, eq(fromTx.id, transactionLinks.fromTxId))
			.innerJoin(toTx, eq(toTx.id, transactionLinks.toTxId))
			.where(eq(transactionLinks.workspaceId, workspaceId)),
		db.query.workspaces.findFirst({
			where: eq(workspaces.id, workspaceId),
			columns: { linkToleranceEur: true }
		})
	]);

	const ranked = rankLinkCandidates(
		{
			id: tx.id,
			description: tx.description,
			amount: parseFloat(tx.amount),
			openEur: openEur(tx.amount, source?.netEur ?? null),
			daysDiff: 0
		},
		rows.map((r) => ({
			...r,
			amount: parseFloat(r.amount),
			daysDiff: Number(r.daysDiff),
			openEur: openEur(r.amount, r.netEur)
		})),
		{
			toleranceEur: parseFloat(workspace?.linkToleranceEur ?? '0'),
			pastPairs: new Set(pastLinks.map((l) => pairKey(l.fromDesc, l.toDesc)))
		}
	);
	return ranked.slice(0, LINK_CANDIDATES_LIMIT).map((r) => ({
		id: r.id,
		accountingDate: r.accountingDate,
		description: r.description,
		amount: r.amount,
		currency: r.currency,
		accountName: r.accountName,
		daysDiff: r.daysDiff
	}));
}

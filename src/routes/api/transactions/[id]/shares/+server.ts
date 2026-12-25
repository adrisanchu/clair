import { error, json } from '@sveltejs/kit';
import { eq, inArray } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '$lib/server/db/index.js';
import {
	authUser,
	bankAccountMembers,
	bankAccounts,
	transactionShares,
	transactions
} from '$lib/server/db/schema.js';
import { getFullAccessAccountIds } from '$lib/server/db/access.js';
import { validateShares } from '$lib/shares.js';

/** The transaction, if the user can see its rows in full. */
async function loadTx(id: string, userId: string) {
	const tx = await db.query.transactions.findFirst({ where: eq(transactions.id, id) });
	if (!tx) throw error(404, 'Transaction not found');
	const accessible = await getFullAccessAccountIds(userId);
	if (!accessible.includes(tx.bankAccountId)) throw error(404, 'Transaction not found');
	return tx;
}

/** The account's members with their names; an account without rows is 100% its owner's. */
async function accountMembers(bankAccountId: string) {
	const rows = await db
		.select({ userId: bankAccountMembers.userId, share: bankAccountMembers.share })
		.from(bankAccountMembers)
		.where(eq(bankAccountMembers.bankAccountId, bankAccountId));
	const members =
		rows.length > 0
			? rows.map((r) => ({
					userId: r.userId,
					share: r.share === null ? null : parseFloat(r.share)
				}))
			: [
					{
						userId: (await db.query.bankAccounts.findFirst({
							where: eq(bankAccounts.id, bankAccountId),
							columns: { ownerUserId: true }
						}))!.ownerUserId,
						share: 1
					}
				];
	const names = await db
		.select({ id: authUser.id, name: authUser.name })
		.from(authUser)
		.where(
			inArray(
				authUser.id,
				members.map((m) => m.userId)
			)
		);
	return members.map((m) => ({
		...m,
		name: names.find((n) => n.id === m.userId)?.name ?? 'Someone'
	}));
}

// ─── GET /api/transactions/[id]/shares ───────────────────────────────────────
// The account's members (and their default split) and this transaction's own shares, if any.

export const GET: RequestHandler = async ({ params, locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	const tx = await loadTx(params.id, locals.user.id);
	const [members, overrides] = await Promise.all([
		accountMembers(tx.bankAccountId),
		db
			.select({ userId: transactionShares.userId, share: transactionShares.share })
			.from(transactionShares)
			.where(eq(transactionShares.transactionId, tx.id))
	]);
	return json({
		members,
		overrides: overrides.map((o) => ({ userId: o.userId, share: parseFloat(o.share) })),
		editable: !tx.isOpeningBalance && !tx.transferCounterpartId && !tx.conversionCounterpartId
	});
};

// ─── PUT /api/transactions/[id]/shares ───────────────────────────────────────
// body { shares: [{ userId, share }] } — who this one transaction belongs to, overriding the
// account's split. Shares cover account members only and add up to 1. An empty list goes back
// to the account's split. Not on transfer/conversion legs or opening balances (not spending).

export const PUT: RequestHandler = async ({ params, request, locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	const tx = await loadTx(params.id, locals.user.id);
	if (tx.isOpeningBalance || tx.transferCounterpartId || tx.conversionCounterpartId)
		throw error(400, 'Transfers, conversions and opening balances have no owner split');

	const body = await request.json().catch(() => ({}));
	if (!Array.isArray(body.shares)) throw error(400, 'shares must be a list');
	const shares: { userId: string; share: number }[] = body.shares.map(
		(s: { userId?: unknown; share?: unknown }) => ({
			userId: String(s.userId ?? ''),
			share: Number(s.share)
		})
	);

	if (shares.length > 0) {
		if (shares.some((s) => !Number.isFinite(s.share))) throw error(400, 'share must be a number');
		const invalid = validateShares(shares, { allowEqual: false });
		if (invalid) throw error(400, invalid);
		const memberIds = new Set((await accountMembers(tx.bankAccountId)).map((m) => m.userId));
		if (shares.some((s) => !memberIds.has(s.userId)))
			throw error(400, 'Shares can only go to the account’s members');
	}

	await db.transaction(async (t) => {
		await t.delete(transactionShares).where(eq(transactionShares.transactionId, tx.id));
		// A member with 0 needs no row: no row in an override already means 0.
		const rows = shares.filter((s) => s.share > 0);
		if (rows.length > 0)
			await t
				.insert(transactionShares)
				.values(
					rows.map((s) => ({ transactionId: tx.id, userId: s.userId, share: s.share.toFixed(4) }))
				);
	});
	return json({ shares });
};

import { error, json } from '@sveltejs/kit';
import { and, eq, isNull, ne } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '$lib/server/db/index.js';
import { bankAccountMembers, bankAccounts } from '$lib/server/db/schema.js';
import { disconnectAccount } from '$lib/server/bank-sync/connections.js';

async function getOwnedAccount(accountId: string, userId: string) {
	const account = await db.query.bankAccounts.findFirst({
		where: and(
			eq(bankAccounts.id, accountId),
			eq(bankAccounts.ownerUserId, userId),
			isNull(bankAccounts.deletedAt)
		)
	});
	if (!account) throw error(404, 'Account not found');
	return account;
}

const VALID_VISIBILITY = new Set(['private', 'stats_only', 'full']);

// ─── PATCH /api/accounts/[id] ─────────────────────────────────────────────────
// Update display name, visibility and/or the last 4 IBAN digits. Owner only.

export const PATCH: RequestHandler = async ({ params, request, locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');

	const account = await getOwnedAccount(params.id, locals.user.id);

	const body = await request.json();
	const { displayName, visibility, ibanLast4 } = body;

	if (!displayName && !visibility && ibanLast4 === undefined) throw error(400, 'Nothing to update');
	if (ibanLast4 !== undefined) {
		if (account.accountType === 'cash') throw error(400, 'Cash accounts have no IBAN');
		if (typeof ibanLast4 !== 'string' || !/^\d{4}$/.test(ibanLast4))
			throw error(400, 'ibanLast4 must be exactly 4 digits');
	}
	if (displayName !== undefined && !displayName?.trim())
		throw error(400, 'displayName cannot be empty');
	if (visibility !== undefined && !VALID_VISIBILITY.has(visibility))
		throw error(400, 'visibility must be private | stats_only | full');

	// A joint account's other members need to see its transactions: it stays 'full'.
	if (visibility && visibility !== 'full') {
		const others = await db
			.select({ userId: bankAccountMembers.userId })
			.from(bankAccountMembers)
			.where(
				and(
					eq(bankAccountMembers.bankAccountId, params.id),
					ne(bankAccountMembers.userId, account.ownerUserId)
				)
			);
		if (others.length > 0)
			throw error(400, 'A joint account stays visible to its members. Remove them first.');
	}

	const patch: Record<string, unknown> = {};
	if (displayName) patch.displayName = displayName.trim();
	if (visibility) patch.visibility = visibility;
	if (ibanLast4 !== undefined) patch.ibanLast4 = ibanLast4;

	const [updated] = await db
		.update(bankAccounts)
		.set(patch)
		.where(eq(bankAccounts.id, params.id))
		.returning({
			id: bankAccounts.id,
			displayName: bankAccounts.displayName,
			visibility: bankAccounts.visibility,
			ibanLast4: bankAccounts.ibanLast4
		});

	return json(updated);
};

// ─── DELETE /api/accounts/[id] ────────────────────────────────────────────────
// Hard-delete an account and all its data. Owner only.
// Postgres ON DELETE CASCADE handles the rest:
//   bankAccounts → csvUploads, transactions

export const DELETE: RequestHandler = async ({ params, locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');

	await getOwnedAccount(params.id, locals.user.id);

	// Close the bank session first if this was its last account (the link would cascade anyway).
	await disconnectAccount(params.id);
	await db.delete(bankAccounts).where(eq(bankAccounts.id, params.id));

	return new Response(null, { status: 204 });
};

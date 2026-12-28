import { error, json } from '@sveltejs/kit';
import { and, eq, isNull } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '$lib/server/db/index.js';
import { bankAccountLinks, bankAccounts } from '$lib/server/db/schema.js';
import { getAccessibleAccountIds } from '$lib/server/db/access.js';
import {
	BANK_AUTH_PURPOSES,
	isBankSyncProfile,
	type BankAuthPurpose
} from '$lib/constants/bank-sync.js';
import { isBankSyncConfigured } from '$lib/server/bank-sync/crypto.js';
import {
	BankSyncError,
	describeError,
	disconnectAccount,
	startConnection
} from '$lib/server/bank-sync/connections.js';

// ─── /api/accounts/[id]/connect ──────────────────────────────────────────────
// POST { aspspName, aspspCountry, purpose? } → { url }: the bank's login page (Enable Banking
// redirect). purpose 'history' / 'preview_history' runs that once the user is back.
// DELETE → stop syncing this account (its transactions stay).

async function loadAccount(id: string, userId: string) {
	const account = await db.query.bankAccounts.findFirst({
		where: and(eq(bankAccounts.id, id), isNull(bankAccounts.deletedAt))
	});
	if (!account) throw error(404, 'Account not found');
	if (!(await getAccessibleAccountIds(userId)).includes(account.id))
		throw error(403, 'Access denied to this account');
	return account;
}

export const POST: RequestHandler = async ({ params, request, locals, url }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	if (!isBankSyncConfigured()) throw error(503, 'Bank sync is not enabled on this server');
	const account = await loadAccount(params.id, locals.user.id);
	if (!isBankSyncProfile(account.bankProfileId))
		throw error(400, 'Bank sync is not available for this bank yet');

	const body = await request.json().catch(() => ({}));
	const { aspspName, aspspCountry, purpose } = body as Record<string, unknown>;
	if (typeof aspspName !== 'string' || typeof aspspCountry !== 'string')
		throw error(400, 'aspspName and aspspCountry are required');

	try {
		return json(
			await startConnection({
				userId: locals.user.id,
				account,
				aspspName,
				aspspCountry: aspspCountry.toUpperCase(),
				origin: url.origin,
				purpose: BANK_AUTH_PURPOSES.includes(purpose as BankAuthPurpose)
					? (purpose as BankAuthPurpose)
					: 'connect'
			})
		);
	} catch (e) {
		throw error(e instanceof BankSyncError ? e.status : 502, describeError(e));
	}
};

export const DELETE: RequestHandler = async ({ params, locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	const account = await loadAccount(params.id, locals.user.id);
	const link = await db.query.bankAccountLinks.findFirst({
		where: eq(bankAccountLinks.bankAccountId, account.id),
		with: { connection: { columns: { userId: true } } }
	});
	if (!link) return json({ ok: true });
	// The person who connected it, or the account's owner.
	if (link.connection.userId !== locals.user.id && account.ownerUserId !== locals.user.id)
		throw error(403, 'Only the person who connected this account, or its owner, can disconnect it');
	await disconnectAccount(account.id);
	return json({ ok: true });
};

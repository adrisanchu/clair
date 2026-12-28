import { error, json } from '@sveltejs/kit';
import { and, eq, isNull } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '$lib/server/db/index.js';
import { bankAccounts } from '$lib/server/db/schema.js';
import { getAccessibleAccountIds } from '$lib/server/db/access.js';
import { syncAccount } from '$lib/server/bank-sync/sync.js';
import { BankSyncError, describeError } from '$lib/server/bank-sync/connections.js';

// ─── POST /api/accounts/[id]/sync ────────────────────────────────────────────
// Read new transactions from the bank and import them like a file upload. Returns the import
// result (same shape as /import) with `ok: true`, or `{ ok: false, needsReconnect, message }`.

// Body { mode: 'history' } reads everything the bank shares (only right after a bank login).
export const POST: RequestHandler = async ({ params, request, locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	const account = await db.query.bankAccounts.findFirst({
		where: and(eq(bankAccounts.id, params.id), isNull(bankAccounts.deletedAt)),
		columns: { id: true }
	});
	if (!account) throw error(404, 'Account not found');
	const accessibleIds = await getAccessibleAccountIds(locals.user.id);
	if (!accessibleIds.includes(account.id)) throw error(403, 'Access denied to this account');

	const body = await request.json().catch(() => ({}));
	const mode = (body as { mode?: unknown }).mode === 'history' ? 'history' : 'incremental';

	try {
		return json(
			await syncAccount({ bankAccountId: account.id, userId: locals.user.id, accessibleIds, mode })
		);
	} catch (e) {
		throw error(e instanceof BankSyncError ? e.status : 500, describeError(e));
	}
};

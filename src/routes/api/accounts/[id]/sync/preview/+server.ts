import { error, json } from '@sveltejs/kit';
import { and, eq, isNull } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '$lib/server/db/index.js';
import { bankAccounts } from '$lib/server/db/schema.js';
import { getAccessibleAccountIds } from '$lib/server/db/access.js';
import { previewAccount } from '$lib/server/bank-sync/preview.js';
import { BankSyncError, describeError } from '$lib/server/bank-sync/connections.js';

// ─── POST /api/accounts/[id]/sync/preview ────────────────────────────────────
// What Sync now would import from the last 90 days, without writing anything: each row with its
// vendor, merchant category and whether it is new, already in Clair or would go to review.
// POST, not GET: it calls the bank, so it must not be prefetched or cached.

// Body { history: true } previews everything the bank shares (412 when a fresh login is needed).
export const POST: RequestHandler = async ({ params, request, locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	const account = await db.query.bankAccounts.findFirst({
		where: and(eq(bankAccounts.id, params.id), isNull(bankAccounts.deletedAt)),
		columns: { id: true }
	});
	if (!account) throw error(404, 'Account not found');
	if (!(await getAccessibleAccountIds(locals.user.id)).includes(account.id))
		throw error(403, 'Access denied to this account');

	try {
		const body = await request.json().catch(() => ({}));
		return json(
			await previewAccount(account.id, {
				history: (body as { history?: unknown }).history === true
			})
		);
	} catch (e) {
		throw error(e instanceof BankSyncError ? e.status : 502, describeError(e));
	}
};

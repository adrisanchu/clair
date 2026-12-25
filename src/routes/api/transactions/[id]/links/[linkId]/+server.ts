import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getFullAccessAccountIds } from '$lib/server/db/access.js';
import { deleteLink, LinkError } from '$lib/server/transaction-links.js';

// ─── DELETE /api/transactions/[id]/links/[linkId] ────────────────────────────
// Removes one link of this transaction; both rows count at face value again.

export const DELETE: RequestHandler = async ({ params, locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	try {
		await deleteLink(params.linkId, params.id, await getFullAccessAccountIds(locals.user.id));
		return json({ ok: true });
	} catch (e) {
		if (e instanceof LinkError) throw error(404, e.message);
		throw e;
	}
};

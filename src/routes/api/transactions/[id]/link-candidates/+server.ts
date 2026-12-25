import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getFullAccessAccountIds } from '$lib/server/db/access.js';
import { LinkError, queryLinkCandidates } from '$lib/server/transaction-links.js';

// ─── GET /api/transactions/[id]/link-candidates?q=… ──────────────────────────
// Rows of the opposite sign that could pay this one back (or that it pays back), in any account
// the user sees in full, the same one included. Closest in time first.

export const GET: RequestHandler = async ({ params, url, locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	try {
		const items = await queryLinkCandidates(
			params.id,
			url.searchParams.get('q') ?? '',
			await getFullAccessAccountIds(locals.user.id)
		);
		return json({ items });
	} catch (e) {
		if (e instanceof LinkError) throw error(404, e.message);
		throw e;
	}
};

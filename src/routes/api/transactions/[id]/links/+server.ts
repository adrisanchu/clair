import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getFullAccessAccountIds } from '$lib/server/db/access.js';
import { createLink, LinkError, listLinks } from '$lib/server/transaction-links.js';
import { LINK_TYPES, type LinkType } from '$lib/constants/links.js';

// ─── GET /api/transactions/[id]/links ────────────────────────────────────────
// The transaction's links in both directions, with its gross and net EUR value.

export const GET: RequestHandler = async ({ params, locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	try {
		return json(await listLinks(params.id, await getFullAccessAccountIds(locals.user.id)));
	} catch (e) {
		if (e instanceof LinkError) throw error(404, e.message);
		throw e;
	}
};

// ─── POST /api/transactions/[id]/links ───────────────────────────────────────
// body { otherId, type: 'reimburses' | 'refunds', amount?: number }. The inflow pays back the
// outflow, whichever of the two this one is. `amount` is the part of the inflow given to the
// outflow, in the inflow's currency; omitted = all of it.

export const POST: RequestHandler = async ({ params, request, locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	const body = await request.json().catch(() => ({}));
	const type = body.type ?? 'reimburses';
	if (!LINK_TYPES.includes(type)) throw error(400, 'type must be reimburses | refunds');
	if (typeof body.otherId !== 'string') throw error(400, 'otherId is required');
	const amount =
		body.amount === undefined || body.amount === null || body.amount === ''
			? null
			: Number(body.amount);
	if (amount !== null && !(Number.isFinite(amount) && amount > 0))
		throw error(400, 'amount must be a positive number');

	try {
		const link = await createLink({
			aId: params.id,
			bId: body.otherId,
			type: type as LinkType,
			amount,
			userId: locals.user.id,
			accessibleIds: await getFullAccessAccountIds(locals.user.id)
		});
		return json(link, { status: 201 });
	} catch (e) {
		if (e instanceof LinkError) throw error(400, e.message);
		throw e;
	}
};

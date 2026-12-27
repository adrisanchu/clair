import { error, json } from '@sveltejs/kit';
import { isOwner } from '$lib/server/workspaces.js';
import { eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '$lib/server/db/index.js';
import { workspaces } from '$lib/server/db/schema.js';
import { MAX_LINK_TOLERANCE_EUR } from '$lib/constants/links.js';

// ─── PATCH /api/settings/workspace ───────────────────────────────────────────
// Workspace-wide preferences. Owner only.
//   linkToleranceEur: how much larger than an expense's remaining cost a payback may be and still
//   be linked (capped at the cost, the difference staying on the payback). 0 – MAX_LINK_TOLERANCE_EUR.

export const PATCH: RequestHandler = async ({ request, locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	if (!isOwner(locals)) throw error(403, 'Owner only');
	if (!locals.user.workspaceId) throw error(403, 'No workspace');

	const body = await request.json().catch(() => ({}));
	const tolerance = Number(body.linkToleranceEur);
	if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance > MAX_LINK_TOLERANCE_EUR)
		throw error(400, `linkToleranceEur must be between 0 and ${MAX_LINK_TOLERANCE_EUR}`);

	const [updated] = await db
		.update(workspaces)
		.set({ linkToleranceEur: tolerance.toFixed(2) })
		.where(eq(workspaces.id, locals.user.workspaceId))
		.returning({ linkToleranceEur: workspaces.linkToleranceEur });
	return json({ linkToleranceEur: parseFloat(updated.linkToleranceEur) });
};

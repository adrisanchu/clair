import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { isOwner } from '$lib/server/workspaces.js';
import { revokeInvite } from '$lib/server/invites.js';

// ─── DELETE /api/workspaces/invites/[id] ─────────────────────────────────────
// Revoke a pending invite of the active workspace: its link stops working. Owner only.

export const DELETE: RequestHandler = async ({ params, locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	if (!locals.workspace || !isOwner(locals)) throw error(403, 'Owner only');
	if (!(await revokeInvite(locals.workspace.id, params.id))) throw error(404, 'Invite not found');
	return new Response(null, { status: 204 });
};

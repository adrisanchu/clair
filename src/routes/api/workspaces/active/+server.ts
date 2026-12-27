import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { switchWorkspace } from '$lib/server/workspaces.js';

// ─── PUT /api/workspaces/active ──────────────────────────────────────────────
// { workspaceId } → open another of my workspaces. The choice is per user (auth.user.workspace_id),
// so every device follows it on its next request.

export const PUT: RequestHandler = async ({ request, locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	const body = await request.json().catch(() => ({}));
	if (typeof body.workspaceId !== 'string') throw error(400, 'workspaceId is required');
	if (!(await switchWorkspace(locals.user.id, body.workspaceId)))
		throw error(403, 'Not a member of that workspace');
	return json({ workspaceId: body.workspaceId });
};

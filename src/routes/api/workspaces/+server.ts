import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { cleanWorkspaceName, createWorkspace, listMyWorkspaces } from '$lib/server/workspaces.js';
import { MAX_WORKSPACE_NAME_LENGTH } from '$lib/constants/workspaces.js';

// ─── GET /api/workspaces ─────────────────────────────────────────────────────
// The workspaces I belong to, with my role and their member count.

export const GET: RequestHandler = async ({ locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	return json({ workspaces: await listMyWorkspaces(locals.user.id) });
};

// ─── POST /api/workspaces ────────────────────────────────────────────────────
// { name } → a new workspace I own, with the default categories, opened right away.

export const POST: RequestHandler = async ({ request, locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	const body = await request.json().catch(() => ({}));
	const name = cleanWorkspaceName(body.name);
	if (!name) throw error(400, `Name must be 1–${MAX_WORKSPACE_NAME_LENGTH} characters`);
	const id = await createWorkspace(locals.user.id, name);
	return json({ id, name }, { status: 201 });
};

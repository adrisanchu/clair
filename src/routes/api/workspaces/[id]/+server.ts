import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	cleanWorkspaceName,
	deleteWorkspace,
	getMembership,
	renameWorkspace
} from '$lib/server/workspaces.js';
import { MAX_WORKSPACE_NAME_LENGTH } from '$lib/constants/workspaces.js';

// ─── PATCH /api/workspaces/[id] ──────────────────────────────────────────────
// { name } → rename a workspace. Its owners only.

export const PATCH: RequestHandler = async ({ params, request, locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	const membership = await getMembership(locals.user.id, params.id);
	if (membership?.role !== 'owner') throw error(403, 'Owner only');

	const body = await request.json().catch(() => ({}));
	const name = cleanWorkspaceName(body.name);
	if (!name) throw error(400, `Name must be 1–${MAX_WORKSPACE_NAME_LENGTH} characters`);
	await renameWorkspace(params.id, name);
	return json({ id: params.id, name });
};

// ─── DELETE /api/workspaces/[id] ─────────────────────────────────────────────
// Delete an empty workspace (no bank accounts, soft-deleted ones included) that isn't your only
// one. Owner only. Returns the workspace you land on.

const DELETE_ERRORS = {
	forbidden: [403, 'Owner only'],
	has_accounts: [409, 'Delete its bank accounts first'],
	only_workspace: [409, "You can't delete your only workspace"]
} as const;

export const DELETE: RequestHandler = async ({ params, locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	const result = await deleteWorkspace(params.id, locals.user.id);
	if (!result.ok) {
		const [status, message] = DELETE_ERRORS[result.error];
		throw error(status, message);
	}
	return json({ workspaceId: result.nextWorkspaceId });
};

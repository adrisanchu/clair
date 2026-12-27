import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getMembership, removeMember } from '$lib/server/workspaces.js';

// ─── DELETE /api/workspaces/[id]/members/[userId] ────────────────────────────
// An owner removes a member, or anyone leaves (their own userId). Refused for the last owner and
// while the person still owns bank accounts in the workspace.

export const DELETE: RequestHandler = async ({ params, locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	const actor = await getMembership(locals.user.id, params.id);
	if (!actor) throw error(403, 'Not a member of that workspace');

	const result = await removeMember(params.id, params.userId, {
		userId: locals.user.id,
		role: actor.role
	});
	if (result.ok) return json({ removed: params.userId });

	switch (result.error) {
		case 'forbidden':
			throw error(403, 'Owner only');
		case 'not_member':
			throw error(404, 'Not a member');
		case 'last_owner':
			throw error(409, 'A workspace needs an owner: the last one can’t leave');
		case 'owns_accounts':
			throw error(
				409,
				`Still owns ${result.accounts.length === 1 ? 'an account' : `${result.accounts.length} accounts`} here (${result.accounts.join(', ')}). Delete them or hand them over first.`
			);
	}
};

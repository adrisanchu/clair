import { error } from '@sveltejs/kit';
import { count, eq } from 'drizzle-orm';
import type { PageServerLoad } from './$types';
import { db } from '$lib/server/db/index.js';
import { bankAccounts, workspaces } from '$lib/server/db/schema.js';
import { isOwner, listMembers, listMyWorkspaces } from '$lib/server/workspaces.js';
import { listPendingInvites } from '$lib/server/invites.js';
import { MAX_WORKSPACE_MEMBERS } from '$lib/constants/workspaces';

export const load: PageServerLoad = async ({ locals, depends }) => {
	if (!locals.user) error(401);
	if (!locals.workspace) error(403, 'No workspace');
	depends('app:workspace');

	const id = locals.workspace.id;
	const owner = isOwner(locals);
	const [row, members, invites, [accounts], mine] = await Promise.all([
		db.query.workspaces.findFirst({
			where: eq(workspaces.id, id),
			columns: { createdAt: true }
		}),
		listMembers(id),
		owner ? listPendingInvites(id) : Promise.resolve([]),
		db.select({ n: count() }).from(bankAccounts).where(eq(bankAccounts.workspaceId, id)),
		listMyWorkspaces(locals.user.id)
	]);

	return {
		workspace: { ...locals.workspace, createdAt: row?.createdAt ?? null },
		isOwner: owner,
		currentUserId: locals.user.id,
		members,
		invites,
		accountCount: accounts.n,
		workspaceCount: mine.length,
		maxMembers: MAX_WORKSPACE_MEMBERS
	};
};

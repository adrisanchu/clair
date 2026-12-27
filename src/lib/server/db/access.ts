import { and, eq, isNull, ne, or } from 'drizzle-orm';
import { db } from './index.js';
import { authUser, bankAccounts, workspaceMembers } from './schema.js';

/**
 * The workspace the user has open, provided they're still a member of it. A user removed from
 * their active workspace gets nothing here until hooks.server.ts moves their pointer.
 */
export async function activeWorkspaceId(userId: string): Promise<string | null> {
	const [row] = await db
		.select({ workspaceId: workspaceMembers.workspaceId })
		.from(authUser)
		.innerJoin(
			workspaceMembers,
			and(
				eq(workspaceMembers.workspaceId, authUser.workspaceId),
				eq(workspaceMembers.userId, authUser.id)
			)
		)
		.where(eq(authUser.id, userId))
		.limit(1);
	return row?.workspaceId ?? null;
}

/**
 * Returns all bank account IDs the given user can access:
 * - All accounts they own (any visibility)
 * - Workspace accounts owned by others where visibility is 'stats_only' or 'full'
 */
export async function getAccessibleAccountIds(userId: string): Promise<string[]> {
	const workspaceId = await activeWorkspaceId(userId);
	if (!workspaceId) return [];

	const rows = await db
		.select({ id: bankAccounts.id })
		.from(bankAccounts)
		.where(
			and(
				eq(bankAccounts.workspaceId, workspaceId),
				isNull(bankAccounts.deletedAt),
				or(eq(bankAccounts.ownerUserId, userId), ne(bankAccounts.visibility, 'private'))
			)
		);

	return rows.map((r) => r.id);
}

/**
 * Returns account IDs where the user can view individual transactions:
 * - All accounts they own (any visibility)
 * - Workspace accounts with visibility = 'full' (stats_only excluded)
 */
export async function getFullAccessAccountIds(userId: string): Promise<string[]> {
	const workspaceId = await activeWorkspaceId(userId);
	if (!workspaceId) return [];

	const rows = await db
		.select({ id: bankAccounts.id })
		.from(bankAccounts)
		.where(
			and(
				eq(bankAccounts.workspaceId, workspaceId),
				isNull(bankAccounts.deletedAt),
				or(eq(bankAccounts.ownerUserId, userId), eq(bankAccounts.visibility, 'full'))
			)
		);

	return rows.map((r) => r.id);
}

/**
 * Returns true if the user can upload CSVs to the given account:
 * - They own the account, OR
 * - They are a workspace member and the account has 'full' visibility
 */
export async function canUploadToAccount(userId: string, accountId: string): Promise<boolean> {
	const workspaceId = await activeWorkspaceId(userId);
	if (!workspaceId) return false;

	const account = await db.query.bankAccounts.findFirst({
		where: and(eq(bankAccounts.id, accountId), isNull(bankAccounts.deletedAt)),
		columns: { ownerUserId: true, workspaceId: true, visibility: true }
	});
	if (!account) return false;
	if (account.workspaceId !== workspaceId) return false;
	if (account.ownerUserId === userId) return true;

	return account.visibility === 'full';
}

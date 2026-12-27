import { and, asc, eq, sql } from 'drizzle-orm';
import { db } from './db/index.js';
import { authUser, categories, workspaceMembers, workspaces } from './db/schema.js';
import { defaultCategoryRows } from './workspace-setup.js';
import { MAX_WORKSPACE_NAME_LENGTH, type WorkspaceRole } from '$lib/constants/workspaces';

/** The workspace a request runs in: `locals.workspace`, set by hooks.server.ts. */
export interface ActiveWorkspace {
	id: string;
	name: string;
	role: WorkspaceRole;
}

/** Owner of the active workspace. Use for every owner-only endpoint. */
export function isOwner(locals: App.Locals): boolean {
	return locals.workspace?.role === 'owner';
}

/** The user's membership in one workspace, with its name, or null when they aren't a member. */
export async function getMembership(
	userId: string,
	workspaceId: string
): Promise<ActiveWorkspace | null> {
	const [row] = await db
		.select({ id: workspaces.id, name: workspaces.name, role: workspaceMembers.role })
		.from(workspaceMembers)
		.innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
		.where(and(eq(workspaceMembers.userId, userId), eq(workspaceMembers.workspaceId, workspaceId)))
		.limit(1);
	return row ?? null;
}

/**
 * Resolves the workspace a user works in for this request. `pointer` is `auth.user.workspace_id`.
 * When it no longer names one of their workspaces (removed, deleted, never set), the pointer moves
 * to their oldest membership, or is cleared when they have none.
 */
export async function resolveActiveWorkspace(
	userId: string,
	pointer: string | null | undefined
): Promise<ActiveWorkspace | null> {
	if (pointer) {
		const current = await getMembership(userId, pointer);
		if (current) return current;
	}
	const [fallback] = await db
		.select({ id: workspaces.id, name: workspaces.name, role: workspaceMembers.role })
		.from(workspaceMembers)
		.innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
		.where(eq(workspaceMembers.userId, userId))
		.orderBy(asc(workspaceMembers.joinedAt), asc(workspaces.createdAt))
		.limit(1);
	const next = fallback?.id ?? null;
	if (next !== (pointer ?? null)) {
		await db.update(authUser).set({ workspaceId: next }).where(eq(authUser.id, userId));
	}
	return fallback ?? null;
}

export interface WorkspaceSummary extends ActiveWorkspace {
	memberCount: number;
}

/** Every workspace the user belongs to, oldest membership first. */
export async function listMyWorkspaces(userId: string): Promise<WorkspaceSummary[]> {
	return db
		.select({
			id: workspaces.id,
			name: workspaces.name,
			role: workspaceMembers.role,
			memberCount: sql<number>`(select count(*)::int from ${workspaceMembers} m where m.workspace_id = ${workspaces.id})`
		})
		.from(workspaceMembers)
		.innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
		.where(eq(workspaceMembers.userId, userId))
		.orderBy(asc(workspaceMembers.joinedAt), asc(workspaces.createdAt));
}

/** Opens another of the user's workspaces. False when they aren't a member of it. */
export async function switchWorkspace(userId: string, workspaceId: string): Promise<boolean> {
	if (!(await getMembership(userId, workspaceId))) return false;
	await db.update(authUser).set({ workspaceId }).where(eq(authUser.id, userId));
	return true;
}

/** Trims a workspace name; null when it's empty or too long. */
export function cleanWorkspaceName(raw: unknown): string | null {
	if (typeof raw !== 'string') return null;
	const name = raw.trim().replace(/\s+/g, ' ');
	if (!name || name.length > MAX_WORKSPACE_NAME_LENGTH) return null;
	return name;
}

/** Creates a workspace owned by the user, with the default categories, and opens it. */
export async function createWorkspace(userId: string, name: string): Promise<string> {
	return db.transaction(async (tx) => {
		const [ws] = await tx
			.insert(workspaces)
			.values({ name, ownerId: userId })
			.returning({ id: workspaces.id });
		await tx.insert(workspaceMembers).values({ workspaceId: ws.id, userId, role: 'owner' });
		await tx.insert(categories).values(defaultCategoryRows(ws.id));
		await tx.update(authUser).set({ workspaceId: ws.id }).where(eq(authUser.id, userId));
		return ws.id;
	});
}

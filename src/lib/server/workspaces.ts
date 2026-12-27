import { and, asc, count, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from './db/index.js';
import {
	authUser,
	bankAccountMembers,
	bankAccounts,
	categories,
	costGroups,
	csvColumnMappings,
	currencyConversions,
	invites,
	recurringStreams,
	transactionLinks,
	transactionShares,
	transactions,
	workspaceMembers,
	workspaces
} from './db/schema.js';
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

/** Renames a workspace. */
export async function renameWorkspace(workspaceId: string, name: string): Promise<void> {
	await db.update(workspaces).set({ name }).where(eq(workspaces.id, workspaceId));
}

export interface MemberRow {
	userId: string;
	name: string;
	email: string;
	role: WorkspaceRole;
	joinedAt: Date;
}

/** A workspace's members, owners first, then by join date. */
export async function listMembers(workspaceId: string): Promise<MemberRow[]> {
	return db
		.select({
			userId: workspaceMembers.userId,
			name: authUser.name,
			email: authUser.email,
			role: workspaceMembers.role,
			joinedAt: workspaceMembers.joinedAt
		})
		.from(workspaceMembers)
		.innerJoin(authUser, eq(authUser.id, workspaceMembers.userId))
		.where(eq(workspaceMembers.workspaceId, workspaceId))
		.orderBy(sql`${workspaceMembers.role} = 'owner' desc`, asc(workspaceMembers.joinedAt));
}

export type RemoveMemberResult =
	| { ok: true }
	| { ok: false; error: 'not_member' | 'forbidden' | 'last_owner' }
	| { ok: false; error: 'owns_accounts'; accounts: string[] };

/**
 * Takes someone out of a workspace: an owner removing a member, or anyone leaving. Refused for
 * the last owner and while they still own bank accounts there (delete or hand those over first).
 * Their joint-account memberships and per-transaction shares in the workspace go too: joint
 * accounts fall back to an equal split among who's left, and transactions they had a share in
 * fall back to the account's split.
 */
export async function removeMember(
	workspaceId: string,
	targetUserId: string,
	actor: { userId: string; role: WorkspaceRole }
): Promise<RemoveMemberResult> {
	const leaving = actor.userId === targetUserId;
	if (!leaving && actor.role !== 'owner') return { ok: false, error: 'forbidden' };

	const target = await getMembership(targetUserId, workspaceId);
	if (!target) return { ok: false, error: 'not_member' };

	if (target.role === 'owner') {
		const [owners] = await db
			.select({ n: count() })
			.from(workspaceMembers)
			.where(
				and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.role, 'owner'))
			);
		if (owners.n <= 1) return { ok: false, error: 'last_owner' };
	}

	const owned = await db
		.select({ name: bankAccounts.displayName })
		.from(bankAccounts)
		.where(
			and(
				eq(bankAccounts.workspaceId, workspaceId),
				eq(bankAccounts.ownerUserId, targetUserId),
				isNull(bankAccounts.deletedAt)
			)
		);
	if (owned.length > 0)
		return { ok: false, error: 'owns_accounts', accounts: owned.map((a) => a.name) };

	await db.transaction(async (tx) => {
		const accountIds = tx
			.select({ id: bankAccounts.id })
			.from(bankAccounts)
			.where(eq(bankAccounts.workspaceId, workspaceId));

		// Joint accounts they were part of: drop them, and reset explicit shares (they no longer
		// add up to 1) so the account splits equally among who's left.
		const jointIds = (
			await tx
				.delete(bankAccountMembers)
				.where(
					and(
						eq(bankAccountMembers.userId, targetUserId),
						inArray(bankAccountMembers.bankAccountId, accountIds)
					)
				)
				.returning({ id: bankAccountMembers.bankAccountId })
		).map((r) => r.id);
		if (jointIds.length > 0) {
			await tx
				.update(bankAccountMembers)
				.set({ share: null })
				.where(inArray(bankAccountMembers.bankAccountId, jointIds));
		}

		// Per-transaction overrides that gave them a share: back to the account's split.
		const touched = tx
			.select({ id: transactionShares.transactionId })
			.from(transactionShares)
			.innerJoin(transactions, eq(transactions.id, transactionShares.transactionId))
			.where(
				and(
					eq(transactionShares.userId, targetUserId),
					inArray(transactions.bankAccountId, accountIds)
				)
			);
		await tx.delete(transactionShares).where(inArray(transactionShares.transactionId, touched));

		await tx
			.delete(workspaceMembers)
			.where(
				and(
					eq(workspaceMembers.workspaceId, workspaceId),
					eq(workspaceMembers.userId, targetUserId)
				)
			);
	});
	return { ok: true };
}

export type DeleteWorkspaceResult =
	| { ok: true; nextWorkspaceId: string }
	| { ok: false; error: 'forbidden' | 'has_accounts' | 'only_workspace' };

/**
 * Deletes a workspace that holds no bank accounts (soft-deleted ones included), with its
 * categories, cost groups, mappings, invites and members. Owner only, and never your only
 * workspace: you move to your next one.
 */
export async function deleteWorkspace(
	workspaceId: string,
	actorUserId: string
): Promise<DeleteWorkspaceResult> {
	const membership = await getMembership(actorUserId, workspaceId);
	if (membership?.role !== 'owner') return { ok: false, error: 'forbidden' };

	const [accounts] = await db
		.select({ n: count() })
		.from(bankAccounts)
		.where(eq(bankAccounts.workspaceId, workspaceId));
	if (accounts.n > 0) return { ok: false, error: 'has_accounts' };

	const mine = await listMyWorkspaces(actorUserId);
	const next = mine.find((w) => w.id !== workspaceId);
	if (!next) return { ok: false, error: 'only_workspace' };

	await db.transaction(async (tx) => {
		await tx.delete(transactionLinks).where(eq(transactionLinks.workspaceId, workspaceId));
		await tx.delete(recurringStreams).where(eq(recurringStreams.workspaceId, workspaceId));
		await tx.delete(currencyConversions).where(eq(currencyConversions.workspaceId, workspaceId));
		await tx.delete(csvColumnMappings).where(eq(csvColumnMappings.workspaceId, workspaceId));
		await tx.delete(costGroups).where(eq(costGroups.workspaceId, workspaceId));
		await tx.delete(categories).where(eq(categories.workspaceId, workspaceId));
		await tx.delete(invites).where(eq(invites.workspaceId, workspaceId));
		// Members cascade with the workspace. Anyone who had it open moves on their next request.
		await tx.delete(workspaces).where(eq(workspaces.id, workspaceId));
		await tx.update(authUser).set({ workspaceId: next.id }).where(eq(authUser.id, actorUserId));
	});
	return { ok: true, nextWorkspaceId: next.id };
}

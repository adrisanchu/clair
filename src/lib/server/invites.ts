import { createHash, randomBytes } from 'node:crypto';
import { and, count, eq, gt, isNull, sql } from 'drizzle-orm';
import { db } from './db/index.js';
import { authUser, invites, workspaceMembers, workspaces } from './db/schema.js';
import { INVITE_TTL_DAYS, MAX_WORKSPACE_MEMBERS } from '$lib/constants/workspaces';

/**
 * Workspace invites (#22). The raw token lives only in the link; the table keeps its SHA-256.
 * An invite is pending while it's unused and unexpired, and counts against the member cap.
 */

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(raw: unknown): string | null {
	if (typeof raw !== 'string') return null;
	const email = raw.trim().toLowerCase();
	return EMAIL_PATTERN.test(email) && email.length <= 254 ? email : null;
}

export function hashToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

const pending = () => and(isNull(invites.usedAt), gt(invites.expiresAt, sql`now()`));

export type InviteError = 'invalid_email' | 'cap_reached' | 'already_member' | 'already_invited';

export const INVITE_ERROR_MESSAGES: Record<InviteError, string> = {
	invalid_email: 'Enter a valid email address',
	cap_reached: `A workspace holds at most ${MAX_WORKSPACE_MEMBERS} members, pending invites included`,
	already_member: 'That person is already a member',
	already_invited: 'That email already has a pending invite'
};

/** Members plus pending invites: what the cap counts. */
export async function seatsTaken(workspaceId: string): Promise<number> {
	const [[members], [invited]] = await Promise.all([
		db
			.select({ n: count() })
			.from(workspaceMembers)
			.where(eq(workspaceMembers.workspaceId, workspaceId)),
		db
			.select({ n: count() })
			.from(invites)
			.where(and(eq(invites.workspaceId, workspaceId), pending()))
	]);
	return members.n + invited.n;
}

/**
 * Creates an invite and returns the raw token (shown once). Refused at the member cap, for an
 * existing member, or when the email already has a pending invite.
 */
export async function createInvite(
	workspaceId: string,
	invitedById: string,
	rawEmail: unknown
): Promise<
	| { ok: true; id: string; email: string; token: string; expiresAt: Date }
	| { ok: false; error: InviteError }
> {
	const email = normalizeEmail(rawEmail);
	if (!email) return { ok: false, error: 'invalid_email' };

	const [member] = await db
		.select({ id: workspaceMembers.id })
		.from(workspaceMembers)
		.innerJoin(authUser, eq(authUser.id, workspaceMembers.userId))
		.where(
			and(eq(workspaceMembers.workspaceId, workspaceId), sql`lower(${authUser.email}) = ${email}`)
		)
		.limit(1);
	if (member) return { ok: false, error: 'already_member' };

	const [dup] = await db
		.select({ id: invites.id })
		.from(invites)
		.where(and(eq(invites.workspaceId, workspaceId), eq(invites.email, email), pending()))
		.limit(1);
	if (dup) return { ok: false, error: 'already_invited' };

	if ((await seatsTaken(workspaceId)) >= MAX_WORKSPACE_MEMBERS)
		return { ok: false, error: 'cap_reached' };

	const token = randomBytes(32).toString('hex');
	const expiresAt = new Date(Date.now() + INVITE_TTL_DAYS * 24 * 60 * 60 * 1000);
	const [row] = await db
		.insert(invites)
		.values({ workspaceId, email, tokenHash: hashToken(token), invitedById, expiresAt })
		.returning({ id: invites.id });
	return { ok: true, id: row.id, email, token, expiresAt };
}

export interface PendingInvite {
	id: string;
	email: string;
	expiresAt: Date;
	createdAt: Date;
}

export async function listPendingInvites(workspaceId: string): Promise<PendingInvite[]> {
	return db
		.select({
			id: invites.id,
			email: invites.email,
			expiresAt: invites.expiresAt,
			createdAt: invites.createdAt
		})
		.from(invites)
		.where(and(eq(invites.workspaceId, workspaceId), pending()))
		.orderBy(invites.createdAt);
}

/** Deletes a pending invite of the workspace. False when there's none with that id. */
export async function revokeInvite(workspaceId: string, inviteId: string): Promise<boolean> {
	const deleted = await db
		.delete(invites)
		.where(
			and(eq(invites.id, inviteId), eq(invites.workspaceId, workspaceId), isNull(invites.usedAt))
		)
		.returning({ id: invites.id });
	return deleted.length > 0;
}

export interface InviteView {
	id: string;
	email: string;
	workspaceId: string;
	workspaceName: string;
	inviterName: string;
	expiresAt: Date;
	usedAt: Date | null;
}

/** The invite behind a link, valid or not (the page explains why it can't be used). */
export async function findInviteByToken(token: string): Promise<InviteView | null> {
	if (!/^[0-9a-f]{64}$/.test(token)) return null;
	const [row] = await db
		.select({
			id: invites.id,
			email: invites.email,
			workspaceId: invites.workspaceId,
			workspaceName: workspaces.name,
			inviterName: authUser.name,
			expiresAt: invites.expiresAt,
			usedAt: invites.usedAt
		})
		.from(invites)
		.innerJoin(workspaces, eq(workspaces.id, invites.workspaceId))
		.leftJoin(authUser, eq(authUser.id, invites.invitedById))
		.where(eq(invites.tokenHash, hashToken(token)))
		.limit(1);
	if (!row) return null;
	return { ...row, inviterName: row.inviterName ?? 'Someone' };
}

export function inviteState(invite: InviteView | null): 'valid' | 'used' | 'expired' | 'missing' {
	if (!invite) return 'missing';
	if (invite.usedAt) return 'used';
	if (invite.expiresAt.getTime() <= Date.now()) return 'expired';
	return 'valid';
}

/** True when some workspace has a pending invite for this email: the only way to sign up. */
export async function hasPendingInviteFor(rawEmail: string): Promise<boolean> {
	const email = normalizeEmail(rawEmail);
	if (!email) return false;
	const [row] = await db
		.select({ id: invites.id })
		.from(invites)
		.where(and(eq(invites.email, email), pending()))
		.limit(1);
	return !!row;
}

export type AcceptError = 'invalid' | 'wrong_account';

/**
 * Redeems an invite for a signed-in user: membership (as member), the workspace opened, the
 * invite marked used. The invite's email must be the user's. Safe against a double submit: only
 * one request can claim the unused invite.
 */
export async function acceptInvite(
	token: string,
	user: { id: string; email: string }
): Promise<{ ok: true; workspaceId: string } | { ok: false; error: AcceptError }> {
	const invite = await findInviteByToken(token);
	if (inviteState(invite) !== 'valid' || !invite) return { ok: false, error: 'invalid' };
	if (normalizeEmail(user.email) !== invite.email) return { ok: false, error: 'wrong_account' };

	return db.transaction(async (tx) => {
		const claimed = await tx
			.update(invites)
			.set({ usedAt: new Date() })
			.where(and(eq(invites.id, invite.id), pending()))
			.returning({ id: invites.id });
		if (claimed.length === 0) return { ok: false as const, error: 'invalid' as const };
		await tx
			.insert(workspaceMembers)
			.values({ workspaceId: invite.workspaceId, userId: user.id, role: 'member' })
			.onConflictDoNothing();
		await tx
			.update(authUser)
			.set({ workspaceId: invite.workspaceId })
			.where(eq(authUser.id, user.id));
		return { ok: true as const, workspaceId: invite.workspaceId };
	});
}

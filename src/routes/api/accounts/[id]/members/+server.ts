import { error, json } from '@sveltejs/kit';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '$lib/server/db/index.js';
import { bankAccountMembers, bankAccounts, workspaceMembers } from '$lib/server/db/schema.js';
import { validateShares } from '$lib/shares.js';

// ─── PUT /api/accounts/[id]/members ──────────────────────────────────────────
// Sets whose money the account is: body { members: [{ userId, share: number | null }] }.
// share null on every member = equal split (1/n); otherwise shares are set on all and add up to 1.
// Owner only; members must belong to the workspace. A member other than the owner makes the
// account visible to them in full (visibility 'full'), or they couldn't see what they pay for.

export const PUT: RequestHandler = async ({ params, request, locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');

	const account = await db.query.bankAccounts.findFirst({
		where: and(
			eq(bankAccounts.id, params.id),
			eq(bankAccounts.ownerUserId, locals.user.id),
			isNull(bankAccounts.deletedAt)
		)
	});
	if (!account) throw error(404, 'Account not found');

	const body = await request.json().catch(() => ({}));
	if (!Array.isArray(body.members)) throw error(400, 'members must be a list');
	const members: { userId: string; share: number | null }[] = body.members.map(
		(m: { userId?: unknown; share?: unknown }) => ({
			userId: String(m.userId ?? ''),
			share: m.share === null || m.share === undefined ? null : Number(m.share)
		})
	);
	if (members.some((m) => m.share !== null && !Number.isFinite(m.share)))
		throw error(400, 'share must be a number or null');
	const invalid = validateShares(members, { allowEqual: true });
	if (invalid) throw error(400, invalid);

	const inWorkspace = await db
		.select({ id: workspaceMembers.userId })
		.from(workspaceMembers)
		.where(
			and(
				eq(workspaceMembers.workspaceId, account.workspaceId),
				inArray(
					workspaceMembers.userId,
					members.map((m) => m.userId)
				)
			)
		);
	if (inWorkspace.length !== members.length)
		throw error(400, 'Every member must belong to the workspace');

	const joint = members.some((m) => m.userId !== account.ownerUserId);
	await db.transaction(async (tx) => {
		await tx.delete(bankAccountMembers).where(eq(bankAccountMembers.bankAccountId, account.id));
		await tx.insert(bankAccountMembers).values(
			members.map((m) => ({
				bankAccountId: account.id,
				userId: m.userId,
				share: m.share === null ? null : m.share.toFixed(4)
			}))
		);
		if (joint && account.visibility !== 'full')
			await tx
				.update(bankAccounts)
				.set({ visibility: 'full' })
				.where(eq(bankAccounts.id, account.id));
	});

	return json({ members, visibility: joint ? 'full' : account.visibility });
};

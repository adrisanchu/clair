import { error } from '@sveltejs/kit';
import { and, asc, desc, eq, isNull, ne, sql } from 'drizzle-orm';
import type { PageServerLoad } from './$types';
import { db } from '$lib/server/db/index.js';
import {
	authUser,
	bankAccountMembers,
	bankAccounts,
	categories,
	costGroups,
	csvUploads,
	workspaceMembers
} from '$lib/server/db/schema.js';
import { getAccessibleAccountIds } from '$lib/server/db/access.js';
import { getEurBalances } from '$lib/server/balance.js';
import { queryNetInvested } from '$lib/server/db/queries.js';
import { getProfile } from '$lib/server/parsers/index.js';
import { getBankSyncState } from '$lib/server/bank-sync/sync.js';

export const load: PageServerLoad = async ({ params, locals }) => {
	if (!locals.user) error(401);

	const accessibleIds = await getAccessibleAccountIds(locals.user.id);
	if (!accessibleIds.includes(params.id)) error(404, 'Account not found');

	const account = await db.query.bankAccounts.findFirst({
		where: and(eq(bankAccounts.id, params.id), isNull(bankAccounts.deletedAt))
	});
	if (!account) error(404, 'Account not found');

	const isOwner = account.ownerUserId === locals.user.id;

	const [uploads, partner, cats, groups, eurBalances, netInvested] = await Promise.all([
		db
			.select({ upload: csvUploads, uploaderName: authUser.name })
			.from(csvUploads)
			.leftJoin(authUser, eq(authUser.id, csvUploads.userId))
			.where(eq(csvUploads.bankAccountId, params.id))
			.orderBy(desc(csvUploads.uploadedAt))
			.limit(20),

		locals.user.workspaceId
			? db
					.select({ id: authUser.id, name: authUser.name })
					.from(workspaceMembers)
					.innerJoin(authUser, eq(authUser.id, workspaceMembers.userId))
					.where(
						and(
							eq(workspaceMembers.workspaceId, locals.user.workspaceId),
							ne(workspaceMembers.userId, locals.user.id)
						)
					)
					.limit(1)
					.then((rows) => rows[0] ?? null)
			: Promise.resolve(null),

		// Categories + cost groups power the manual "Add transaction" sheet (cash accounts).
		locals.user.workspaceId
			? db
					.select()
					.from(categories)
					.where(eq(categories.workspaceId, locals.user.workspaceId))
					.orderBy(
						sql`COALESCE(${categories.parentId}, ${categories.id})`,
						asc(categories.sortOrder),
						asc(categories.name)
					)
			: Promise.resolve([]),
		locals.user.workspaceId
			? db
					.select()
					.from(costGroups)
					.where(eq(costGroups.workspaceId, locals.user.workspaceId))
					.orderBy(asc(costGroups.sortOrder), asc(costGroups.name))
			: Promise.resolve([]),
		getEurBalances([params.id]),
		queryNetInvested([params.id])
	]);

	// Joint account: whose money it is (members + shares) and who could be added.
	const [members, workspaceUsers, bankSync] = await Promise.all([
		db
			.select({ userId: bankAccountMembers.userId, share: bankAccountMembers.share })
			.from(bankAccountMembers)
			.where(eq(bankAccountMembers.bankAccountId, params.id)),
		db
			.select({ id: authUser.id, name: authUser.name })
			.from(workspaceMembers)
			.innerJoin(authUser, eq(authUser.id, workspaceMembers.userId))
			.where(eq(workspaceMembers.workspaceId, account.workspaceId))
			.orderBy(asc(authUser.name)),
		getBankSyncState(account, locals.user.id)
	]);

	return {
		account: {
			...account,
			currentBalance: parseFloat(account.currentBalance),
			balanceEur: eurBalances.get(params.id)?.balanceEur ?? 0,
			eurPartial: eurBalances.get(params.id)?.eurPartial ?? false,
			netInvested: netInvested.get(params.id) ?? 0
		},
		// Only the counts are sent: the outcome id lists can be long and the page just links to them.
		uploads: uploads.map(({ upload: u, uploaderName }) => ({
			id: u.id,
			filename: u.filename,
			source: u.source,
			profileName:
				u.source === 'bank_sync'
					? 'Bank sync'
					: (getProfile(u.bankProfileId)?.displayName ?? u.bankProfileId),
			uploadedAt: u.uploadedAt,
			uploadedByMe: u.userId === locals.user!.id,
			uploaderName,
			dateRangeFrom: u.dateRangeFrom,
			dateRangeTo: u.dateRangeTo,
			importedCount: u.importedCount,
			flaggedCount: u.flaggedCount,
			// Older uploads have no outcome: no per-row ids, so their counts can't be deep-linked.
			hasOutcome: u.outcome != null,
			updatedCount: u.outcome?.updatedIds.length ?? u.statusUpdates,
			duplicateCount: u.outcome?.duplicateIds.length ?? u.duplicateCount
		})),
		isOwner,
		partner: partner ?? null,
		members: members.map((m) => ({
			userId: m.userId,
			share: m.share === null ? null : parseFloat(m.share)
		})),
		workspaceUsers,
		bankSync,
		currentUserId: locals.user.id,
		categories: cats,
		costGroups: groups
	};
};

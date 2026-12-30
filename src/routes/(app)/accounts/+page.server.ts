import { error } from '@sveltejs/kit';
import { and, count, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { PageServerLoad } from './$types';
import { db } from '$lib/server/db/index.js';
import { authUser, bankAccounts, csvUploads, transactions } from '$lib/server/db/schema.js';
import { getAccessibleAccountIds } from '$lib/server/db/access.js';
import { getAllProfiles } from '$lib/server/parsers/index.js';
import { getUnresolvedFxAccounts } from '$lib/server/currency-converter.js';
import { getEurBalances } from '$lib/server/balance.js';
import { queryNetInvested } from '$lib/server/db/queries.js';
import { getBankSyncBadges } from '$lib/server/bank-sync/sync.js';

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user) error(401);

	const user = await db.query.authUser.findFirst({
		where: eq(authUser.id, locals.user.id),
		columns: { workspaceId: true }
	});

	const accessibleIds = await getAccessibleAccountIds(locals.user.id);

	const accounts =
		accessibleIds.length === 0
			? []
			: await db
					.select({
						id: bankAccounts.id,
						displayName: bankAccounts.displayName,
						institutionName: bankAccounts.institutionName,
						accountType: bankAccounts.accountType,
						bankProfileId: bankAccounts.bankProfileId,
						ibanLast4: bankAccounts.ibanLast4,
						currency: bankAccounts.currency,
						currentBalance: bankAccounts.currentBalance,
						status: bankAccounts.status,
						visibility: bankAccounts.visibility,
						ownerUserId: bankAccounts.ownerUserId,
						createdAt: bankAccounts.createdAt,
						txCount: count(transactions.id),
						lastUploadedAt: sql<Date | null>`(SELECT to_char(MAX(${csvUploads.uploadedAt}), 'YYYY-MM-DD"T"HH24:MI:SS"Z"') FROM ${csvUploads} WHERE ${csvUploads.bankAccountId} = ${bankAccounts.id})`
					})
					.from(bankAccounts)
					.leftJoin(
						transactions,
						and(
							eq(transactions.bankAccountId, bankAccounts.id),
							eq(transactions.isOpeningBalance, false)
						)
					)
					.where(and(inArray(bankAccounts.id, accessibleIds), isNull(bankAccounts.deletedAt)))
					.groupBy(bankAccounts.id)
					.orderBy(bankAccounts.createdAt);

	const [unresolvedFx, eurBalances, netInvested, bankSync] = await Promise.all([
		user?.workspaceId ? getUnresolvedFxAccounts(user.workspaceId) : Promise.resolve([]),
		getEurBalances(accounts.map((a) => a.id)),
		queryNetInvested(accounts.map((a) => a.id)),
		getBankSyncBadges(accounts)
	]);

	return {
		accounts: accounts.map((a) => ({
			...a,
			currentBalance: parseFloat(a.currentBalance),
			balanceEur: eurBalances.get(a.id)?.balanceEur ?? 0,
			eurPartial: eurBalances.get(a.id)?.eurPartial ?? false,
			netInvested: netInvested.get(a.id) ?? 0,
			isOwner: a.ownerUserId === locals.user!.id,
			bankSync: bankSync.get(a.id) ?? { state: 'none' as const }
		})),
		profiles: getAllProfiles().map((p) => ({
			id: p.bankProfileId,
			displayName: p.displayName
		})),
		unresolvedFx
	};
};

import { error } from '@sveltejs/kit';
import { isOwner } from '$lib/server/workspaces.js';
import { asc, eq, sql } from 'drizzle-orm';
import type { PageServerLoad } from './$types';
import { db } from '$lib/server/db/index.js';
import { categories, costGroups, workspaces } from '$lib/server/db/schema.js';

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user) error(401);
	if (!locals.user.workspaceId) error(403);

	const workspaceId = locals.user.workspaceId;

	const [rows, costGroupRows, workspace] = await Promise.all([
		db
			.select()
			.from(categories)
			.where(eq(categories.workspaceId, workspaceId))
			.orderBy(
				sql`coalesce((select p.sort_order from ${categories} p where p.id = ${categories.parentId}), ${categories.sortOrder})`,
				sql`(${categories.parentId} is not null)`,
				asc(categories.sortOrder),
				asc(categories.name)
			),
		db
			.select()
			.from(costGroups)
			.where(eq(costGroups.workspaceId, workspaceId))
			.orderBy(asc(costGroups.sortOrder), asc(costGroups.name)),
		db.query.workspaces.findFirst({
			where: eq(workspaces.id, workspaceId),
			columns: { linkToleranceEur: true }
		})
	]);

	return {
		categories: rows,
		costGroups: costGroupRows,
		linkToleranceEur: parseFloat(workspace?.linkToleranceEur ?? '1'),
		isOwner: isOwner(locals)
	};
};

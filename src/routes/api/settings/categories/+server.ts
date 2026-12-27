import { error, json } from '@sveltejs/kit';
import { isOwner } from '$lib/server/workspaces.js';
import { and, asc, eq, isNull, max, sql } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '$lib/server/db/index.js';
import { categories } from '$lib/server/db/schema.js';
import {
	CATEGORY_KINDS,
	DEFAULT_CATEGORY_KIND,
	isCategoryKind
} from '$lib/constants/categories.js';

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

// ─── GET /api/settings/categories ────────────────────────────────────────────
// Returns all categories for the user's workspace, ordered for display:
// top-level categories first (by sortOrder, then name), subcategories grouped
// under their parents. Returned as a flat array; clients build the tree.

export const GET: RequestHandler = async ({ locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	if (!locals.user.workspaceId) throw error(403, 'No workspace');

	const rows = await db
		.select()
		.from(categories)
		.where(eq(categories.workspaceId, locals.user.workspaceId))
		// Root's sort_order first (children borrow their parent's), parent before its
		// children, then siblings by their own sort_order.
		.orderBy(
			sql`coalesce((select p.sort_order from ${categories} p where p.id = ${categories.parentId}), ${categories.sortOrder})`,
			sql`(${categories.parentId} is not null)`,
			asc(categories.sortOrder),
			asc(categories.name)
		);

	return json(rows);
};

// ─── POST /api/settings/categories ───────────────────────────────────────────
// Creates a new category or subcategory. Owner only.

export const POST: RequestHandler = async ({ request, locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	if (!isOwner(locals)) throw error(403, 'Owner only');
	if (!locals.user.workspaceId) throw error(403, 'No workspace');

	const body = await request.json();
	const { name, color = '#6b7280', parentId = null, sortOrder = undefined } = body;
	// Top-level categories always carry a kind (default expense); a subcategory defaults to
	// null = "same as parent".
	const kind = body.kind === undefined ? (parentId === null ? DEFAULT_CATEGORY_KIND : null) : body.kind;

	if (!name?.trim()) throw error(400, 'name is required');
	if (name.trim().length > 50) throw error(400, 'name must be 50 characters or fewer');
	if (!COLOR_RE.test(color)) throw error(400, 'color must be a valid hex color (e.g. #f97316)');
	if (kind !== null && !isCategoryKind(kind))
		throw error(400, `kind must be one of: ${CATEGORY_KINDS.join(', ')}`);
	if (kind === null && parentId === null)
		throw error(400, 'A top-level category needs a kind');

	const workspaceId = locals.user.workspaceId;

	// Validate parentId: must exist in same workspace and be a top-level category
	if (parentId !== null) {
		const parent = await db.query.categories.findFirst({
			where: and(eq(categories.id, parentId), eq(categories.workspaceId, workspaceId))
		});
		if (!parent) throw error(400, 'parentId not found in this workspace');
		if (parent.parentId !== null) throw error(400, 'Cannot nest more than one level deep');
	}

	// Uniqueness check: category names are unique per workspace (across levels), since a
	// transaction references its category by text label — two same-named categories would
	// be ambiguous. Enforced at the DB via categories_workspace_name_idx.
	const duplicate = await db.query.categories.findFirst({
		where: and(eq(categories.workspaceId, workspaceId), eq(categories.name, name.trim()))
	});
	if (duplicate) throw error(409, `A category named "${name.trim()}" already exists`);

	// Compute sortOrder: use provided value if explicitly set, otherwise append at end
	const scopeFilter = and(
		eq(categories.workspaceId, workspaceId),
		parentId === null ? isNull(categories.parentId) : eq(categories.parentId, parentId)
	);
	const [{ maxOrder }] = await db
		.select({ maxOrder: max(categories.sortOrder) })
		.from(categories)
		.where(scopeFilter);
	const resolvedSortOrder = sortOrder ?? (maxOrder != null ? maxOrder + 1 : 0);

	const [created] = await db
		.insert(categories)
		.values({ workspaceId, name: name.trim(), color, kind, parentId, sortOrder: resolvedSortOrder })
		.returning();

	return json(created, { status: 201 });
};

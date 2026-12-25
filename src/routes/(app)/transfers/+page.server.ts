import { error } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import type { PageServerLoad } from './$types';
import { db } from '$lib/server/db/index.js';
import { categories } from '$lib/server/db/schema.js';
import { getFullAccessAccountIds } from '$lib/server/db/access.js';
import { queryTransferPairs } from '$lib/server/db/queries.js';
import { listStreamSuggestions } from '$lib/server/recurring-stream-detector.js';
import { effectiveKind } from '$lib/constants/categories.js';

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user) error(401);

	const accessibleIds = await getFullAccessAccountIds(locals.user.id);
	const [{ settled, orphans }, streamRows, cats] = await Promise.all([
		queryTransferPairs(accessibleIds),
		listStreamSuggestions(accessibleIds),
		locals.user.workspaceId
			? db.select().from(categories).where(eq(categories.workspaceId, locals.user.workspaceId))
			: Promise.resolve([])
	]);

	// Income-kind categories (own kind, or inherited from the parent) a stream can be filed under.
	const byId = new Map(cats.map((c) => [c.id, c]));
	const incomeCategories = cats
		.filter((c) => effectiveKind(c, c.parentId ? byId.get(c.parentId) : null) === 'income')
		.map((c) => c.name)
		.sort((a, b) => a.localeCompare(b));

	const streams = streamRows.map((s) => ({ ...s, medianAmount: parseFloat(s.medianAmount) }));

	return { settled, orphans, streams, incomeCategories };
};

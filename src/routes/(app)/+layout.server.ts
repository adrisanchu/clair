import { redirect } from '@sveltejs/kit';
import type { LayoutServerLoad } from './$types';
import { isAiAvailable } from '$lib/server/ai/tagger.js';
import { countUntagged } from '$lib/server/ai/auto-tag.js';
import { getFullAccessAccountIds } from '$lib/server/db/access.js';

export const load: LayoutServerLoad = async ({ locals, depends }) => {
	if (!locals.user) redirect(303, '/login');
	// Re-run via invalidate('app:untagged') after tagging/category edits — not on every navigation.
	depends('app:untagged');

	const aiAvailable = isAiAvailable();
	const untagged = aiAvailable
		? await countUntagged(await getFullAccessAccountIds(locals.user.id))
		: { total: 0, fresh: 0 };

	return { user: locals.user, aiAvailable, untagged };
};

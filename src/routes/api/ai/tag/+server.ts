import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getFullAccessAccountIds } from '$lib/server/db/access.js';
import { isAiAvailable } from '$lib/server/ai/tagger.js';
import { autoTagChunk } from '$lib/server/ai/auto-tag.js';

// ─── POST /api/ai/tag ────────────────────────────────────────────────────────
// AI-tags ONE chunk (≤ TAG_BATCH_SIZE) of already-stored untagged transactions in the
// accounts the user can edit. The client loops, passing back `nextCursor`, until it is
// null. Body (all optional):
//   - cursor           (string | null — keyset cursor from the previous chunk)
//   - includeAttempted (boolean — also retry rows the AI previously skipped; default false)
//
// An AI failure mid-run is an expected outcome, not a server error: it returns 200 with
// `aborted` set and the cursor unchanged, so the client can stop and offer a retry.

export const POST: RequestHandler = async ({ request, locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	if (!locals.user.workspaceId) throw error(403, 'No workspace');
	if (!isAiAvailable()) return json({ error: 'ai_unconfigured' }, { status: 503 });

	const body = await request.json().catch(() => ({}));
	const cursor = body.cursor ?? null;
	const includeAttempted = body.includeAttempted ?? false;
	if (cursor !== null && typeof cursor !== 'string') {
		throw error(400, 'cursor must be a string or null');
	}
	if (typeof includeAttempted !== 'boolean') {
		throw error(400, 'includeAttempted must be a boolean');
	}

	const accountIds = await getFullAccessAccountIds(locals.user.id);
	const result = await autoTagChunk({
		accountIds,
		workspaceId: locals.user.workspaceId,
		cursor,
		includeAttempted
	});

	return json(result);
};

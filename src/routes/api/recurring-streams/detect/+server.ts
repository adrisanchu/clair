import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { refreshStreamSuggestions } from '$lib/server/recurring-stream-detector.js';

// ─── POST /api/recurring-streams/detect ──────────────────────────────────────
// Runs recurring-inflow detection (#91) over the workspace's whole history on demand, e.g. for
// data imported before detection existed. One pass, no batching: it reads the unlinked inflows
// once. Saves suggestions and never touches streams the user has already decided on.
// Returns how many streams are waiting for a decision.

export const POST: RequestHandler = async ({ locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	if (!locals.user.workspaceId) throw error(403, 'No workspace');
	const pending = await refreshStreamSuggestions(locals.user.workspaceId);
	return json({ pending });
};

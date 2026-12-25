import { error, json } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '$lib/server/db/index.js';
import { categories, recurringStreams } from '$lib/server/db/schema.js';
import { getFullAccessAccountIds } from '$lib/server/db/access.js';
import { decideStream, type StreamDecision } from '$lib/server/recurring-stream-detector.js';
import { effectiveKind } from '$lib/constants/categories.js';

// ─── PATCH /api/recurring-streams/[id] ───────────────────────────────────────
// Decide what a recurring inflow stream is (#91) and apply it to its rows:
//   { decision: 'income', categoryLabel }  → its rows are income, in that income-kind category
//   { decision: 'transfer' }               → its rows are movements (out of every report)
//   { decision: 'reject' }                 → not a stream; nothing changes, never suggested again

export const PATCH: RequestHandler = async ({ params, request, locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');

	const stream = await db.query.recurringStreams.findFirst({
		where: eq(recurringStreams.id, params.id)
	});
	if (!stream) throw error(404, 'Stream not found');
	const accessible = await getFullAccessAccountIds(locals.user.id);
	if (!accessible.includes(stream.bankAccountId)) throw error(404, 'Stream not found');

	const body = await request.json().catch(() => ({}));
	let decision: StreamDecision;
	if (body.decision === 'income') {
		const label = typeof body.categoryLabel === 'string' ? body.categoryLabel.trim() : '';
		if (!label) throw error(400, 'categoryLabel is required for income');
		const category = await db.query.categories.findFirst({
			where: and(eq(categories.workspaceId, stream.workspaceId), eq(categories.name, label))
		});
		if (!category) throw error(400, 'Unknown category');
		const parent = category.parentId
			? await db.query.categories.findFirst({ where: eq(categories.id, category.parentId) })
			: null;
		if (effectiveKind(category, parent) !== 'income')
			throw error(400, 'The category must be an income category');
		decision = { decision: 'income', categoryLabel: label };
	} else if (body.decision === 'transfer' || body.decision === 'reject') {
		decision = { decision: body.decision };
	} else {
		throw error(400, 'decision must be income | transfer | reject');
	}

	return json(await decideStream(stream.id, decision, locals.user.id));
};

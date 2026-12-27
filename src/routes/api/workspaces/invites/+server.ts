import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { isOwner } from '$lib/server/workspaces.js';
import { createInvite, INVITE_ERROR_MESSAGES, listPendingInvites } from '$lib/server/invites.js';
import { sendInviteEmail } from '$lib/server/email.js';
import { INVITE_TTL_DAYS } from '$lib/constants/workspaces.js';

// ─── GET /api/workspaces/invites ─────────────────────────────────────────────
// Pending invites of the active workspace. Owner only.

export const GET: RequestHandler = async ({ locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	if (!locals.workspace || !isOwner(locals)) throw error(403, 'Owner only');
	return json({ invites: await listPendingInvites(locals.workspace.id) });
};

// ─── POST /api/workspaces/invites ────────────────────────────────────────────
// { email } → invite someone to the active workspace. Owner only. Emails the link (or prints it
// when Resend isn't set up) and returns it once, so the owner can also share it by hand.
// A failed email doesn't fail the invite: `emailed` says what happened.

const STATUS = { invalid_email: 400, cap_reached: 409, already_member: 409, already_invited: 409 };

export const POST: RequestHandler = async ({ request, locals, url }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	if (!locals.workspace || !isOwner(locals)) throw error(403, 'Owner only');

	const body = await request.json().catch(() => ({}));
	const result = await createInvite(locals.workspace.id, locals.user.id, body.email);
	if (!result.ok) throw error(STATUS[result.error], INVITE_ERROR_MESSAGES[result.error]);

	const link = `${url.origin}/invite/${result.token}`;
	const sent = await sendInviteEmail({
		to: result.email,
		inviterName: locals.user.name,
		workspaceName: locals.workspace.name,
		url: link,
		expiresInDays: INVITE_TTL_DAYS
	});

	return json(
		{
			invite: { id: result.id, email: result.email, expiresAt: result.expiresAt },
			link,
			emailed: sent.sent ? 'sent' : sent.reason
		},
		{ status: 201 }
	);
};

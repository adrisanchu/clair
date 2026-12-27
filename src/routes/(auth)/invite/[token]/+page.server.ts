import { fail, redirect } from '@sveltejs/kit';
import { APIError } from 'better-auth/api';
import type { Actions, PageServerLoad } from './$types';
import { auth } from '$lib/server/auth';
import { acceptInvite, findInviteByToken, inviteState } from '$lib/server/invites';
import { MIN_PASSWORD_LENGTH } from '$lib/constants/auth';

export const load: PageServerLoad = async ({ params, locals }) => {
	const invite = await findInviteByToken(params.token);
	const state = inviteState(invite);
	const signedInAs = locals.user?.email ?? null;
	return {
		state,
		invite:
			invite && state === 'valid'
				? {
						email: invite.email,
						workspaceName: invite.workspaceName,
						inviterName: invite.inviterName,
						expiresAt: invite.expiresAt
					}
				: null,
		signedInAs,
		emailMatches: !!invite && !!signedInAs && signedInAs.toLowerCase() === invite.email
	};
};

export const actions: Actions = {
	// New to Clair: create the account for the invited email, then join.
	register: async ({ request, params }) => {
		const form = await request.formData();
		const name = form.get('name')?.toString().trim() ?? '';
		const password = form.get('password')?.toString() ?? '';
		if (!name) return fail(400, { message: 'Tell us your name.' });
		if (password.length < MIN_PASSWORD_LENGTH)
			return fail(400, { message: `Use at least ${MIN_PASSWORD_LENGTH} characters.` });

		const invite = await findInviteByToken(params.token);
		if (inviteState(invite) !== 'valid' || !invite)
			return fail(410, { message: 'This invite can no longer be used.' });

		let userId: string;
		try {
			const result = await auth.api.signUpEmail({
				body: { email: invite.email, password, name },
				headers: request.headers
			});
			userId = result.user.id;
		} catch (err) {
			if (err instanceof APIError && /exist/i.test(err.message)) {
				return fail(409, {
					message: 'You already have a Clair account. Log in to join.',
					existing: true
				});
			}
			return fail(400, { message: "Couldn't create your account. Please try again." });
		}

		const joined = await acceptInvite(params.token, { id: userId, email: invite.email });
		if (!joined.ok) return fail(410, { message: 'This invite can no longer be used.' });
		redirect(303, '/dashboard');
	},

	// Already signed in as the invited email: join.
	join: async ({ locals, params }) => {
		if (!locals.user) redirect(303, `/login?next=${encodeURIComponent(`/invite/${params.token}`)}`);
		const joined = await acceptInvite(params.token, locals.user);
		if (!joined.ok) {
			return fail(joined.error === 'wrong_account' ? 403 : 410, {
				message:
					joined.error === 'wrong_account'
						? 'This invite is for another email.'
						: 'This invite can no longer be used.'
			});
		}
		redirect(303, '/dashboard');
	},

	// Signed in as someone else: sign out and stay on the invite.
	signOut: async ({ request, params }) => {
		await auth.api.signOut({ headers: request.headers });
		redirect(303, `/invite/${params.token}`);
	}
};

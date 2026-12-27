import { error, fail } from '@sveltejs/kit';
import { APIError } from 'better-auth/api';
import type { Actions, PageServerLoad } from './$types';
import { auth } from '$lib/server/auth';
import { describeUserAgent, isMobileUserAgent } from '$lib/user-agent';
import { MIN_PASSWORD_LENGTH } from '$lib/constants/auth';
import { BANK_SYNC_CALLBACK_PATH } from '$lib/constants/bank-sync';
import { isBankSyncConfigured } from '$lib/server/bank-sync/crypto';
import { getCredentialsInfo } from '$lib/server/bank-sync/credentials';

// Personal settings, the same in every workspace. Everything goes through Better Auth's server
// API with the request's cookies, so session tokens never reach the browser.

export const load: PageServerLoad = async ({ locals, request, url }) => {
	if (!locals.user || !locals.session) error(401);
	const sessions = await auth.api.listSessions({ headers: request.headers });
	const bankSyncConfigured = isBankSyncConfigured();
	return {
		profile: { name: locals.user.name, email: locals.user.email },
		bankSync: {
			configured: bankSyncConfigured,
			credentials: bankSyncConfigured ? await getCredentialsInfo(locals.user.id) : null,
			callbackUrl: `${url.origin}${BANK_SYNC_CALLBACK_PATH}`
		},
		sessions: sessions
			.map((s) => ({
				id: s.id,
				device: describeUserAgent(s.userAgent),
				mobile: isMobileUserAgent(s.userAgent),
				lastActive: s.updatedAt,
				current: s.id === locals.session?.id
			}))
			.sort((a, b) =>
				a.current !== b.current
					? a.current
						? -1
						: 1
					: new Date(b.lastActive).getTime() - new Date(a.lastActive).getTime()
			)
	};
};

export const actions: Actions = {
	name: async ({ request }) => {
		const form = await request.formData();
		const name = form.get('name')?.toString().trim() ?? '';
		if (!name || name.length > 80) return fail(400, { form: 'name', message: 'Enter your name.' });
		await auth.api.updateUser({ body: { name }, headers: request.headers });
		return { form: 'name', ok: true };
	},

	password: async ({ request }) => {
		const form = await request.formData();
		const currentPassword = form.get('currentPassword')?.toString() ?? '';
		const newPassword = form.get('newPassword')?.toString() ?? '';
		const revokeOtherSessions = form.get('revokeOtherSessions') === 'on';
		if (newPassword.length < MIN_PASSWORD_LENGTH)
			return fail(400, {
				form: 'password',
				message: `Use at least ${MIN_PASSWORD_LENGTH} characters.`
			});
		try {
			await auth.api.changePassword({
				body: { currentPassword, newPassword, revokeOtherSessions },
				headers: request.headers
			});
		} catch (err) {
			if (err instanceof APIError)
				return fail(400, { form: 'password', message: 'Your current password is wrong.' });
			throw err;
		}
		return { form: 'password', ok: true };
	},

	revokeSession: async ({ request, locals }) => {
		const id = (await request.formData()).get('id')?.toString();
		if (!id || id === locals.session?.id) return fail(400, { form: 'sessions' });
		const sessions = await auth.api.listSessions({ headers: request.headers });
		const target = sessions.find((s) => s.id === id);
		if (!target) return fail(404, { form: 'sessions' });
		await auth.api.revokeSession({ body: { token: target.token }, headers: request.headers });
		return { form: 'sessions', ok: true };
	},

	revokeOthers: async ({ request }) => {
		await auth.api.revokeOtherSessions({ headers: request.headers });
		return { form: 'sessions', ok: true };
	}
};

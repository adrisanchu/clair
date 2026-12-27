import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { auth } from '$lib/server/auth';
import { APIError } from 'better-auth/api';
import { safeNextPath } from '$lib/safe-redirect';

// ?next=/invite/<token> (and any other same-origin path) brings people back after signing in.
export const load: PageServerLoad = async ({ locals, url }) => {
	const next = safeNextPath(url.searchParams.get('next'));
	if (locals.user) redirect(303, next ?? '/dashboard');
	return {};
};

export const actions: Actions = {
	signIn: async (event) => {
		const next = safeNextPath(event.url.searchParams.get('next'));
		const formData = await event.request.formData();
		const email = formData.get('email')?.toString() ?? '';
		const password = formData.get('password')?.toString() ?? '';

		if (!email || !password) {
			return fail(400, { message: 'Email and password are required.' });
		}

		try {
			await auth.api.signInEmail({ body: { email, password } });
		} catch (error) {
			if (error instanceof APIError) {
				return fail(400, { message: 'Invalid email or password.' });
			}
			return fail(500, { message: 'Something went wrong. Please try again.' });
		}

		redirect(303, next ?? '/dashboard');
	}
};

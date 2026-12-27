import type { Handle } from '@sveltejs/kit';
import { building } from '$app/environment';
import { auth } from '$lib/server/auth';
import { svelteKitHandler } from 'better-auth/svelte-kit';
import { resolveActiveWorkspace } from '$lib/server/workspaces';

const handleBetterAuth: Handle = async ({ event, resolve }) => {
	const session = await auth.api.getSession({ headers: event.request.headers });

	if (session) {
		event.locals.session = session.session;
		event.locals.user = session.user;
		// Membership decides the workspace: a stale pointer (removed, deleted) moves to another one.
		const workspace = await resolveActiveWorkspace(session.user.id, session.user.workspaceId);
		event.locals.workspace = workspace;
		event.locals.user.workspaceId = workspace?.id ?? null;
	}

	return svelteKitHandler({ event, resolve, auth, building });
};

export const handle: Handle = handleBetterAuth;

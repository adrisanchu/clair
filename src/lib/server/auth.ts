import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { sveltekitCookies } from 'better-auth/svelte-kit';
import { getRequestEvent } from '$app/server';
import { env } from '$env/dynamic/private';
import { db } from '$lib/server/db';
import { authUser, authSession, authAccount, authVerification } from './db/auth.schema';

export const auth = betterAuth({
	// Pass the namespaced schema tables so Better Auth writes to auth.user, auth.session, etc.
	database: drizzleAdapter(db, {
		provider: 'pg',
		schema: {
			user: authUser,
			session: authSession,
			account: authAccount,
			verification: authVerification
		}
	}),

	emailAndPassword: { enabled: true },

	session: {
		expiresIn: 60 * 60 * 24 * 30, // 30 days
		updateAge: 60 * 60 * 24 // refresh session TTL daily
	},

	// Expose workspaceId (the workspace the user has open) on auth.user. Roles live in
	// core.workspace_members, read per request by hooks.server.ts into locals.workspace.
	// After editing these, update auth.schema.ts → db:generate → db:migrate
	user: {
		additionalFields: {
			workspaceId: { type: 'string', required: false, input: false }
		}
	},

	// Browsers scope cookies by host, not port, so `npm run dev` (:5173) and `npm run dev:test`
	// (:5174) would overwrite each other's session cookie. Test mode sets its own prefix.
	advanced: {
		cookiePrefix: env.AUTH_COOKIE_PREFIX || 'better-auth'
	},

	plugins: [
		// REQUIRED: fixes cookie propagation in SvelteKit server actions
		sveltekitCookies(getRequestEvent)
	]
});

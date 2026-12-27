import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { sveltekitCookies } from 'better-auth/svelte-kit';
import { getRequestEvent } from '$app/server';
import { env } from '$env/dynamic/private';
import { db } from '$lib/server/db';
import { APIError } from 'better-auth/api';
import { authUser, authSession, authAccount, authVerification } from './db/auth.schema';
import { hasPendingInviteFor } from './invites';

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

	// Clair is invite-only: an account can only be created for an email with a pending invite
	// (/invite/[token]). Seed scripts build their own Better Auth instance, without this hook.
	databaseHooks: {
		user: {
			create: {
				before: async (user) => {
					if (!(await hasPendingInviteFor(user.email))) {
						throw new APIError('FORBIDDEN', { message: 'Clair is invite-only' });
					}
					return { data: user };
				}
			}
		}
	},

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

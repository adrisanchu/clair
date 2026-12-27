import type { Session, User } from 'better-auth';
import type { WorkspaceRole } from '$lib/constants/workspaces';

// See https://svelte.dev/docs/kit/types#app.d.ts
declare global {
	namespace App {
		interface Locals {
			// workspaceId = the workspace this request runs in (hooks.server.ts keeps it a membership).
			user?: User & { workspaceId?: string | null };
			session?: Session;
			// The active workspace and the user's role in it; null when they belong to none.
			workspace?: { id: string; name: string; role: WorkspaceRole } | null;
		}

		// interface Error {}
		// interface PageData {}
		// interface PageState {}
		// interface Platform {}
	}
}

export {};

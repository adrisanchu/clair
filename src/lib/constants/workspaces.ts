/** A member's role in one workspace (`workspace_members.role`). */
export const WORKSPACE_ROLES = ['owner', 'member'] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

/** Members plus pending invites a workspace may hold. Clair is built for couples for now. */
export const MAX_WORKSPACE_MEMBERS = 2;

/** How long an invite link stays valid. */
export const INVITE_TTL_DAYS = 7;

/** Longest workspace name accepted. */
export const MAX_WORKSPACE_NAME_LENGTH = 60;

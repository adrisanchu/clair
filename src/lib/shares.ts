/**
 * Whose money a transaction is (joint accounts). Pure, shared by server and client; the SQL twin
 * is `effectiveShareSql` in server/db/queries.ts — keep them in step.
 *
 * A user's share of a transaction, first match wins:
 *  1. the transaction's own member shares (`transaction_shares`): that user's row, else 0;
 *  2. the account's members (`bank_account_members`): that member's explicit share, or 1/n when
 *     shares are unset (equal split); a non-member gets 0;
 *  3. an account without member rows is 100% its owner's.
 */

export interface MemberShare {
	userId: string;
	/** null = equal split among the members. */
	share: number | null;
}

export function effectiveShare(
	userId: string,
	txShares: { userId: string; share: number }[],
	accountMembers: MemberShare[],
	ownerUserId: string
): number {
	if (txShares.length > 0) return txShares.find((s) => s.userId === userId)?.share ?? 0;
	if (accountMembers.length > 0) {
		const member = accountMembers.find((m) => m.userId === userId);
		if (!member) return 0;
		return member.share ?? 1 / accountMembers.length;
	}
	return userId === ownerUserId ? 1 : 0;
}

/** Shares are stored with 4 decimals; a set of them "adds up to 1" within this tolerance. */
export const SHARE_SUM_TOLERANCE = 0.0005;

/**
 * Checks a list of member shares before saving: every share in [0, 1], no member twice, and either
 * all null (equal split) or all set and adding up to 1. Returns an error message, or null when valid.
 */
export function validateShares(
	shares: { userId: string; share: number | null }[],
	{ allowEqual }: { allowEqual: boolean }
): string | null {
	if (shares.length === 0) return 'At least one member is required';
	if (new Set(shares.map((s) => s.userId)).size !== shares.length) return 'A member appears twice';
	const unset = shares.filter((s) => s.share === null).length;
	if (unset === shares.length) return allowEqual ? null : 'Every member needs a share';
	if (unset > 0) return 'Set a share for every member, or none for an equal split';
	if (shares.some((s) => s.share! < 0 || s.share! > 1)) return 'Shares must be between 0% and 100%';
	const sum = shares.reduce((t, s) => t + s.share!, 0);
	if (Math.abs(sum - 1) > SHARE_SUM_TOLERANCE) return 'Shares must add up to 100%';
	return null;
}

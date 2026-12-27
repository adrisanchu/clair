import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import {
	BankSyncError,
	completeConnection,
	describeError,
	getPendingPick,
	linkAccount
} from '$lib/server/bank-sync/connections.js';

// ─── The bank sends the user back here (Enable Banking redirect) ──────────────
// ?code&state      → create the session; linked → back to the account, else ask which account.
// ?error           → the user cancelled or the bank refused.
// ?request=<id>    → the account picker (a reload-safe URL; the code is single-use).

export const load: PageServerLoad = async ({ url, locals }) => {
	if (!locals.user) error(401);

	const bankError = url.searchParams.get('error');
	if (bankError) {
		const detail = url.searchParams.get('error_description');
		return {
			failure:
				bankError === 'access_denied'
					? 'The bank login was cancelled, or consent was not given.'
					: `The bank answered: ${detail || bankError}`
		};
	}

	const requestId = url.searchParams.get('request');
	if (requestId) {
		const pick = await getPendingPick(locals.user.id, requestId);
		if (!pick) return { failure: 'This bank connection is no longer pending. Connect again.' };
		return {
			pick: {
				requestId,
				account: pick.account,
				accounts: pick.accounts
			}
		};
	}

	const code = url.searchParams.get('code');
	const state = url.searchParams.get('state');
	if (!code || !state) return { failure: 'The bank sent you back without an answer. Try again.' };

	let done;
	try {
		done = await completeConnection({ userId: locals.user.id, state, code });
	} catch (e) {
		return { failure: describeError(e) };
	}
	if (done.linked) redirect(303, `/accounts/${done.bankAccountId}?bankSync=connected`);
	redirect(303, `/bank-sync/callback?request=${done.requestId}`);
};

export const actions: Actions = {
	link: async ({ request, locals }) => {
		if (!locals.user) error(401);
		const form = await request.formData();
		const requestId = form.get('requestId')?.toString() ?? '';
		const uid = form.get('uid')?.toString() ?? '';
		const confirmMismatch = form.get('confirmMismatch') === 'on';
		let bankAccountId: string;
		try {
			({ bankAccountId } = await linkAccount({
				userId: locals.user.id,
				requestId,
				uid,
				confirmMismatch
			}));
		} catch (e) {
			return fail(e instanceof BankSyncError ? e.status : 500, {
				message: describeError(e),
				uid,
				mismatch: e instanceof BankSyncError && e.status === 409
			});
		}
		redirect(303, `/accounts/${bankAccountId}?bankSync=connected`);
	}
};

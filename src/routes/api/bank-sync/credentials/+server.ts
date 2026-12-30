import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { BANK_SYNC_ENVIRONMENTS, type BankSyncEnvironment } from '$lib/constants/bank-sync.js';
import { isBankSyncConfigured } from '$lib/server/bank-sync/crypto.js';
import {
	CredentialsError,
	deleteCredentials,
	getCredentialsInfo,
	saveCredentials
} from '$lib/server/bank-sync/credentials.js';
import { disconnectAllForUser } from '$lib/server/bank-sync/connections.js';

// ─── /api/bank-sync/credentials ──────────────────────────────────────────────
// The signed-in user's own Enable Banking app. GET never returns the key.

export const GET: RequestHandler = async ({ locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	return json({
		configured: isBankSyncConfigured(),
		credentials: await getCredentialsInfo(locals.user.id)
	});
};

// { appId, privateKeyPem, environment } → validated against the live API, then stored encrypted.
export const PUT: RequestHandler = async ({ request, locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	if (!isBankSyncConfigured()) throw error(503, 'Bank sync is not enabled on this server');

	const body = await request.json().catch(() => ({}));
	const { appId, privateKeyPem, environment } = body as Record<string, unknown>;
	if (typeof appId !== 'string' || typeof privateKeyPem !== 'string')
		throw error(400, 'appId and privateKeyPem are required');
	const env: BankSyncEnvironment = BANK_SYNC_ENVIRONMENTS.includes(
		environment as BankSyncEnvironment
	)
		? (environment as BankSyncEnvironment)
		: 'production';

	try {
		const credentials = await saveCredentials(locals.user.id, {
			appId,
			privateKeyPem,
			environment: env
		});
		return json({ credentials });
	} catch (e) {
		if (e instanceof CredentialsError) throw error(400, e.message);
		throw e;
	}
};

// Removing the app closes every bank session it opened first (synced transactions stay).
export const DELETE: RequestHandler = async ({ locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	await disconnectAllForUser(locals.user.id);
	await deleteCredentials(locals.user.id);
	return json({ ok: true });
};

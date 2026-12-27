import { eq } from 'drizzle-orm';
import { db } from '$lib/server/db/index.js';
import { bankSyncCredentials } from '$lib/server/db/schema.js';
import type { BankSyncEnvironment } from '$lib/constants/bank-sync.js';
import { decryptSecret, encryptSecret, normalizePrivateKeyPem } from './crypto.js';
import { EbError, getAspsps, signJwt, type EbCredentials } from './client.js';

// A user's own Enable Banking app ("bring your own app"). One per user: the free restricted
// mode of an app only reaches the accounts its owner linked, so credentials follow the person.

export interface CredentialsInfo {
	appId: string;
	environment: BankSyncEnvironment;
	verifiedAt: Date | null;
}

const APP_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What the UI may see: never the key. */
export async function getCredentialsInfo(userId: string): Promise<CredentialsInfo | null> {
	const row = await db.query.bankSyncCredentials.findFirst({
		where: eq(bankSyncCredentials.userId, userId),
		columns: { appId: true, environment: true, verifiedAt: true }
	});
	return row ?? null;
}

/** The decrypted credentials for API calls, or null when the user has none. */
export async function loadCredentials(userId: string): Promise<EbCredentials | null> {
	const row = await db.query.bankSyncCredentials.findFirst({
		where: eq(bankSyncCredentials.userId, userId)
	});
	if (!row) return null;
	return { appId: row.appId, privateKeyPem: decryptSecret(row.privateKeyEnc) };
}

export class CredentialsError extends Error {}

/**
 * Validate, test against the live API and store a user's app. The test call (the bank list)
 * proves the App ID and key belong together and the app is active; it fails otherwise.
 */
export async function saveCredentials(
	userId: string,
	input: { appId: string; privateKeyPem: string; environment: BankSyncEnvironment }
): Promise<CredentialsInfo> {
	const appId = input.appId.trim();
	if (!APP_ID_PATTERN.test(appId))
		throw new CredentialsError('The App ID is a UUID (xxxxxxxx-xxxx-…)');

	let privateKeyPem: string;
	try {
		privateKeyPem = normalizePrivateKeyPem(input.privateKeyPem);
	} catch (e) {
		throw new CredentialsError((e as Error).message);
	}

	const creds = { appId, privateKeyPem };
	signJwt(creds); // throws early on a key node can't sign with
	try {
		await getAspsps(creds, 'ES');
	} catch (e) {
		if (e instanceof EbError) {
			const hint =
				e.status === 401 || e.status === 403
					? 'Enable Banking refused the key: check the App ID matches this key and the app is active.'
					: e.message;
			throw new CredentialsError(hint);
		}
		throw e;
	}

	const now = new Date();
	const values = {
		userId,
		appId,
		privateKeyEnc: encryptSecret(privateKeyPem),
		environment: input.environment,
		verifiedAt: now,
		updatedAt: now
	};
	await db
		.insert(bankSyncCredentials)
		.values(values)
		.onConflictDoUpdate({ target: bankSyncCredentials.userId, set: values });

	return { appId, environment: input.environment, verifiedAt: now };
}

export async function deleteCredentials(userId: string): Promise<void> {
	await db.delete(bankSyncCredentials).where(eq(bankSyncCredentials.userId, userId));
}

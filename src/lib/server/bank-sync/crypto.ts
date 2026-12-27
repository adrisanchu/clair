import { createCipheriv, createDecipheriv, createPrivateKey, randomBytes } from 'node:crypto';
import { env } from '$env/dynamic/private';

// The user's Enable Banking private key is stored encrypted with AES-256-GCM under
// BANK_SYNC_ENCRYPTION_KEY (32 random bytes, base64: `openssl rand -base64 32`).
// Stored format: `iv.tag.ciphertext`, each part base64. Losing or changing the key makes every
// stored credential unreadable: users then paste their key again.

const ALGO = 'aes-256-gcm';

/** True when the server can store bank credentials. Without the key the feature is hidden. */
export function isBankSyncConfigured(): boolean {
	return readKey() !== null;
}

function readKey(): Buffer | null {
	const raw = env.BANK_SYNC_ENCRYPTION_KEY?.trim();
	if (!raw) return null;
	const key = Buffer.from(raw, 'base64');
	return key.length === 32 ? key : null;
}

function requireKey(): Buffer {
	const key = readKey();
	if (!key) throw new Error('BANK_SYNC_ENCRYPTION_KEY is missing or not 32 bytes of base64');
	return key;
}

export function encryptSecret(plain: string, key: Buffer = requireKey()): string {
	const iv = randomBytes(12);
	const cipher = createCipheriv(ALGO, key, iv);
	const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
	return [iv, cipher.getAuthTag(), ciphertext].map((b) => b.toString('base64')).join('.');
}

/** Throws when the value was encrypted under another key or tampered with. */
export function decryptSecret(stored: string, key: Buffer = requireKey()): string {
	const [iv, tag, ciphertext] = stored.split('.').map((p) => Buffer.from(p, 'base64'));
	if (!iv || !tag || !ciphertext) throw new Error('Malformed encrypted value');
	const decipher = createDecipheriv(ALGO, key, iv);
	decipher.setAuthTag(tag);
	return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

/**
 * Check that a pasted PEM is an RSA private key, and return it normalised (trimmed, LF line
 * endings). Throws a user-facing message otherwise.
 */
export function normalizePrivateKeyPem(pem: string): string {
	const text = pem.replace(/\r\n/g, '\n').trim();
	try {
		const key = createPrivateKey(text);
		if (key.asymmetricKeyType !== 'rsa') throw new Error('not RSA');
	} catch {
		throw new Error('This is not an RSA private key in PEM format (-----BEGIN PRIVATE KEY-----)');
	}
	return text + '\n';
}

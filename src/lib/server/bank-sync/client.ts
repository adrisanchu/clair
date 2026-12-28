import { createSign } from 'node:crypto';
import { EB_API_URL, EB_JWT_TTL_S } from '$lib/constants/bank-sync.js';
import type {
	EbAccount,
	EbAspsp,
	EbBalance,
	EbSession,
	EbSessionCreated,
	EbStartAuthResponse,
	EbTransaction,
	EbTransactionsPage
} from './types.js';

// ─── Enable Banking API client ─────────────────────────────────────────────
// Every call carries a JWT signed with the user's own app key (RS256, `kid` = App ID).
// No SDK and no new dependency: node:crypto signs, fetch calls.

export interface EbCredentials {
	appId: string;
	privateKeyPem: string;
}

/** An API error. `code` is Enable Banking's error name when it sent one (EXPIRED_SESSION…). */
export class EbError extends Error {
	constructor(
		readonly status: number,
		readonly code: string | null,
		message: string
	) {
		super(message);
		this.name = 'EbError';
	}

	/** The bank consent is gone: the user must connect again. */
	get sessionGone(): boolean {
		return (
			this.code === 'EXPIRED_SESSION' ||
			this.code === 'REVOKED_SESSION' ||
			this.code === 'CLOSED_SESSION' ||
			this.code === 'WRONG_SESSION_STATUS'
		);
	}
}

const b64url = (input: Buffer | string) => Buffer.from(input).toString('base64url');

/** The JWT for one API call (the docs' sample uses plain base64; the spec needs base64url). */
export function signJwt(creds: EbCredentials, nowMs = Date.now()): string {
	const iat = Math.floor(nowMs / 1000);
	const header = { typ: 'JWT', alg: 'RS256', kid: creds.appId };
	const body = {
		iss: 'enablebanking.com',
		aud: 'api.enablebanking.com',
		iat,
		exp: iat + EB_JWT_TTL_S
	};
	const unsigned = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(body))}`;
	const signature = createSign('RSA-SHA256').update(unsigned).sign(creds.privateKeyPem);
	return `${unsigned}.${b64url(signature)}`;
}

type Query = Record<string, string | undefined | null>;

async function ebFetch<T>(
	creds: EbCredentials,
	method: 'GET' | 'POST' | 'DELETE',
	path: string,
	opts: { query?: Query; body?: unknown } = {}
): Promise<T> {
	const url = new URL(path, EB_API_URL);
	for (const [k, v] of Object.entries(opts.query ?? {})) if (v) url.searchParams.set(k, v);

	let res: Response;
	try {
		res = await fetch(url, {
			method,
			headers: {
				Authorization: `Bearer ${signJwt(creds)}`,
				...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {})
			},
			body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
		});
	} catch (e) {
		throw new EbError(0, 'NETWORK', `Enable Banking unreachable: ${(e as Error).message}`);
	}

	const text = await res.text();
	const data = text ? safeJson(text) : null;
	if (!res.ok) {
		const err = (data ?? {}) as {
			error?: unknown;
			code?: unknown;
			message?: unknown;
			detail?: unknown;
		};
		const code =
			typeof err.error === 'string' ? err.error : typeof err.code === 'string' ? err.code : null;
		const message =
			(typeof err.message === 'string' && err.message) ||
			(typeof err.detail === 'string' && err.detail) ||
			`Enable Banking answered ${res.status}`;
		throw new EbError(res.status, res.status === 429 ? (code ?? 'RATE_LIMITED') : code, message);
	}
	return data as T;
}

function safeJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

export function getAspsps(creds: EbCredentials, country: string): Promise<EbAspsp[]> {
	return ebFetch<{ aspsps: EbAspsp[] }>(creds, 'GET', '/aspsps', {
		query: { country, psu_type: 'personal', service: 'AIS' }
	}).then((r) => r.aspsps ?? []);
}

export interface StartAuthBody {
	access: { valid_until: string };
	aspsp: { name: string; country: string };
	state: string;
	redirect_url: string;
	psu_type: 'personal' | 'business';
	language?: string;
}

export function startAuth(creds: EbCredentials, body: StartAuthBody): Promise<EbStartAuthResponse> {
	return ebFetch(creds, 'POST', '/auth', { body });
}

export function createSession(creds: EbCredentials, code: string): Promise<EbSessionCreated> {
	return ebFetch(creds, 'POST', '/sessions', { body: { code } });
}

export function getSession(creds: EbCredentials, sessionId: string): Promise<EbSession> {
	return ebFetch(creds, 'GET', `/sessions/${encodeURIComponent(sessionId)}`);
}

export function deleteSession(creds: EbCredentials, sessionId: string): Promise<unknown> {
	return ebFetch(creds, 'DELETE', `/sessions/${encodeURIComponent(sessionId)}`);
}

export function getAccountDetails(creds: EbCredentials, uid: string): Promise<EbAccount> {
	return ebFetch(creds, 'GET', `/accounts/${encodeURIComponent(uid)}/details`);
}

export function getBalances(creds: EbCredentials, uid: string): Promise<EbBalance[]> {
	return ebFetch<{ balances: EbBalance[] }>(
		creds,
		'GET',
		`/accounts/${encodeURIComponent(uid)}/balances`
	).then((r) => r.balances ?? []);
}

/**
 * Every page of an account's transactions from `dateFrom` (yyyy-MM-dd) on. Without `dateFrom`
 * and with `strategy: 'longest'`, the bank returns everything it shares (Enable Banking finds the
 * earliest available point); `dateFrom` would be a hard lower border.
 */
export async function getAllTransactions(
	creds: EbCredentials,
	uid: string,
	opts: { dateFrom?: string; strategy?: 'default' | 'longest' }
): Promise<EbTransaction[]> {
	const all: EbTransaction[] = [];
	let continuationKey: string | null | undefined;
	// A hard stop so a bank that keeps returning a key can't loop forever.
	for (let page = 0; page < 200; page++) {
		const res = await ebFetch<EbTransactionsPage>(
			creds,
			'GET',
			`/accounts/${encodeURIComponent(uid)}/transactions`,
			{
				query: {
					date_from: opts.dateFrom,
					strategy: opts.strategy,
					continuation_key: continuationKey
				}
			}
		);
		all.push(...(res.transactions ?? []));
		continuationKey = res.continuation_key;
		if (!continuationKey) break;
	}
	return all;
}

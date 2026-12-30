// Bank sync through Enable Banking (open banking, PSD2 account information).
// Each user brings their own Enable Banking app: Clair stores its App ID and private key
// (encrypted) and calls the API on their behalf. See src/lib/server/bank-sync/.

/** Enable Banking API base URL (api.tilisy.com is the deprecated alias). */
export const EB_API_URL = 'https://api.enablebanking.com';

/** Lifetime of the JWT signed for each API call. Enable Banking rejects anything over 24 h. */
export const EB_JWT_TTL_S = 3600;

/** Consent asked for when the bank doesn't say otherwise (PSD2 allows up to 180 days). */
export const EB_DEFAULT_CONSENT_DAYS = 180;

/** A pending bank authorization (the `state` round trip) expires after this. */
export const BANK_AUTH_REQUEST_TTL_MIN = 15;

/**
 * Banks share history older than 90 days only for a short time after the user logs in (Enable
 * Banking: "typically around one hour"), then only the last 90 days. A history fetch (or the
 * first sync) inside this window asks for everything; after it, the user logs in again first.
 * A few minutes under the hour, to stay on the safe side.
 */
export const HISTORY_WINDOW_MIN = 55;

/** Why a bank login was started: a plain connect/reconnect, or to read older history after it. */
export const BANK_AUTH_PURPOSES = ['connect', 'history', 'preview_history'] as const;
export type BankAuthPurpose = (typeof BANK_AUTH_PURPOSES)[number];

/** Each sync re-reads this many days before the last one, to catch late-booked rows. */
export const SYNC_OVERLAP_DAYS = 5;

/** Warn the user this many days before the bank consent expires. */
export const CONSENT_WARNING_DAYS = 14;

/** The bank list from Enable Banking is cached in memory this long (per country). */
export const ASPSP_CACHE_TTL_MS = 60 * 60 * 1000;

/**
 * Days apart a synced row and a row imported from a file may be and still be the same
 * transaction (booking vs value date, banks booking weekend payments on Monday).
 */
export const CROSS_SOURCE_DAY_TOLERANCE = 2;

/** Bank profiles whose accounts can be connected. Each needs an entry in bank-sync/hints.ts. */
export const BANK_SYNC_PROFILES = ['bankinter_es', 'caixabank_es', 'revolut_eu'] as const;
export type BankSyncProfile = (typeof BANK_SYNC_PROFILES)[number];

export function isBankSyncProfile(id: string | null | undefined): id is BankSyncProfile {
	return !!id && (BANK_SYNC_PROFILES as readonly string[]).includes(id);
}

/** Where an import came from: an uploaded file or a bank sync. */
export const UPLOAD_SOURCES = ['file', 'bank_sync'] as const;
export type UploadSource = (typeof UPLOAD_SOURCES)[number];

export const BANK_SYNC_ENVIRONMENTS = ['sandbox', 'production'] as const;
export type BankSyncEnvironment = (typeof BANK_SYNC_ENVIRONMENTS)[number];

export const BANK_CONNECTION_STATUSES = ['active', 'expired', 'revoked', 'error'] as const;
export type BankConnectionStatus = (typeof BANK_CONNECTION_STATUSES)[number];

/** The path Enable Banking sends the user back to. Register `${ORIGIN}${it}` in the app. */
export const BANK_SYNC_CALLBACK_PATH = '/bank-sync/callback';

/** ISO 20022 cash account types (Enable Banking `cash_account_type`) → a short label. */
export const CASH_ACCOUNT_TYPE_LABELS: Record<string, string> = {
	CACC: 'Current account',
	SVGS: 'Savings account',
	CARD: 'Card account',
	LOAN: 'Loan',
	MOMA: 'Money market',
	TRAN: 'Transactional account',
	SLRY: 'Salary account',
	CASH: 'Cash account',
	OTHR: 'Account'
};

/** The preview reads this many days back (most banks give ~90 without extra authentication). */
export const PREVIEW_LOOKBACK_DAYS = 90;

/**
 * Wording of a monthly card statement charged to the current account (the total of a credit
 * card's purchases). Flagged in the preview: if the card's own purchases are also in Clair, the
 * total would count them twice.
 */
export const CARD_STATEMENT_PATTERN =
	/liquidaci[oó]n.{0,20}tarj|tarj\w*\.?\s*cr[eé]d|recibo.{0,20}(visa|mastercard|tarj)|cargo.{0,20}tarjeta|card statement|extracto.{0,20}tarj/i;

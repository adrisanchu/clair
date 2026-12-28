import {
	pgSchema,
	pgEnum,
	text,
	timestamp,
	boolean,
	numeric,
	integer,
	jsonb,
	uniqueIndex,
	index,
	check
} from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';
import { authUser } from './auth.schema';
// Relative (not $lib): drizzle-kit loads this file outside SvelteKit's alias resolution.
import { CATEGORY_KINDS } from '../../constants/categories';
import { SECURITY_EVENTS } from '../../constants/securities';
import { STREAM_KINDS, STREAM_STATUSES } from '../../constants/recurring';
import { LINK_TYPES } from '../../constants/links';
import { WORKSPACE_ROLES } from '../../constants/workspaces';
import {
	BANK_AUTH_PURPOSES,
	BANK_CONNECTION_STATUSES,
	BANK_SYNC_ENVIRONMENTS,
	UPLOAD_SOURCES
} from '../../constants/bank-sync';

export { authUser, authSession, authAccount, authVerification } from './auth.schema';

const coreSchema = pgSchema('core');

// ─── Enums ─────────────────────────────────────────────────────────────────
// Enums live in the public schema (Postgres default) for simplicity.

// Declared in $lib/constants so parsers and UI share the same list.
export const securityEventEnum = pgEnum('security_event', SECURITY_EVENTS);

export const accountStatusEnum = pgEnum('account_status', ['no_data', 'active']);

// 'bank' = CSV-backed account (immutable rows, dedup anchored on description).
// 'cash' = manual account (add/edit/delete rows freely — see issue #68).
export const accountTypeEnum = pgEnum('account_type', ['bank', 'cash']);

export const accountVisibilityEnum = pgEnum('account_visibility', [
	'private',
	'stats_only',
	'full'
]);

export const transactionStatusEnum = pgEnum('transaction_status', [
	'pending',
	'posted',
	'review',
	'reverted'
]);

export const syncSourceEnum = pgEnum('sync_source', ['csv_upload', 'cron', 'manual', 'bank_sync']);

// Bank sync (Enable Banking) — see $lib/constants/bank-sync.ts.
export const uploadSourceEnum = pgEnum('upload_source', UPLOAD_SOURCES);
export const bankSyncEnvironmentEnum = pgEnum('bank_sync_environment', BANK_SYNC_ENVIRONMENTS);
export const bankConnectionStatusEnum = pgEnum('bank_connection_status', BANK_CONNECTION_STATUSES);
export const bankAuthPurposeEnum = pgEnum('bank_auth_purpose', BANK_AUTH_PURPOSES);

export const conversionConfidenceEnum = pgEnum('conversion_confidence', [
	'auto',
	'confirmed',
	'manual'
]);

// How a category's rows count in reports (expense / income / investment) — see
// $lib/constants/categories.ts.
export const categoryKindEnum = pgEnum('category_kind', CATEGORY_KINDS);

export const streamKindEnum = pgEnum('stream_kind', STREAM_KINDS);

export const streamStatusEnum = pgEnum('stream_status', STREAM_STATUSES);

export const transactionLinkTypeEnum = pgEnum('transaction_link_type', LINK_TYPES);

export const workspaceRoleEnum = pgEnum('workspace_role', WORKSPACE_ROLES);

// ─── Workspaces ────────────────────────────────────────────────────────────

export const workspaces = coreSchema.table('workspaces', {
	id: text('id')
		.primaryKey()
		.$defaultFn(() => crypto.randomUUID()),
	name: text('name').notNull(),
	// ownerId references auth.user.id — enforced at app layer (cross-schema)
	ownerId: text('owner_id').notNull(),
	// Payback tolerance (EUR) for transaction links: a payback larger than what's left of the
	// expense by up to this much is capped instead of refused. Settings → Links.
	linkToleranceEur: numeric('link_tolerance_eur', { precision: 10, scale: 2 })
		.default('1.00')
		.notNull(),
	createdAt: timestamp('created_at').defaultNow().notNull()
});

// ─── Workspace members ─────────────────────────────────────────────────────
// Who belongs to a workspace, and as what. `auth.user.workspace_id` only points at the workspace a
// user has open; authorization reads this table (see $lib/server/workspaces.ts).

export const workspaceMembers = coreSchema.table(
	'workspace_members',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		workspaceId: text('workspace_id')
			.notNull()
			.references(() => workspaces.id, { onDelete: 'cascade' }),
		// userId references auth.user.id — enforced at app layer (cross-schema)
		userId: text('user_id').notNull(),
		role: workspaceRoleEnum('role').default('member').notNull(),
		joinedAt: timestamp('joined_at').defaultNow().notNull()
	},
	(t) => [
		uniqueIndex('workspace_members_workspace_user_idx').on(t.workspaceId, t.userId),
		index('workspace_members_user_idx').on(t.userId)
	]
);

// ─── Invites ───────────────────────────────────────────────────────────────

export const invites = coreSchema.table('invites', {
	id: text('id')
		.primaryKey()
		.$defaultFn(() => crypto.randomUUID()),
	workspaceId: text('workspace_id')
		.notNull()
		.references(() => workspaces.id),
	email: text('email').notNull(),
	tokenHash: text('token_hash').notNull().unique(),
	// invitedById references auth.user.id — enforced at app layer (cross-schema)
	invitedById: text('invited_by_id').notNull(),
	expiresAt: timestamp('expires_at').notNull(),
	usedAt: timestamp('used_at'),
	createdAt: timestamp('created_at').defaultNow().notNull()
});

// ─── Bank accounts ─────────────────────────────────────────────────────────

export const bankAccounts = coreSchema.table('bank_accounts', {
	id: text('id')
		.primaryKey()
		.$defaultFn(() => crypto.randomUUID()),
	// ownerUserId references auth.user.id — enforced at app layer (cross-schema)
	ownerUserId: text('owner_user_id').notNull(),
	workspaceId: text('workspace_id')
		.notNull()
		.references(() => workspaces.id),
	displayName: text('display_name').notNull(),
	institutionName: text('institution_name').notNull(),
	// 'bank' accounts carry a CSV parser profile; 'cash' accounts have neither
	// a profile nor an IBAN (both nullable). See accountType.
	accountType: accountTypeEnum('account_type').default('bank').notNull(),
	bankProfileId: text('bank_profile_id'),
	ibanLast4: text('iban_last4'),
	currency: text('currency').default('EUR').notNull(),
	currentBalance: numeric('current_balance', { precision: 15, scale: 4 }).default('0').notNull(),
	status: accountStatusEnum('status').default('no_data').notNull(),
	// Controls partner access: private = owner only, stats_only = aggregated data, full = all transactions
	visibility: accountVisibilityEnum('visibility').default('private').notNull(),
	deletedAt: timestamp('deleted_at'),
	createdAt: timestamp('created_at').defaultNow().notNull()
});

// ─── Bank sync (Enable Banking) ────────────────────────────────────────────
// Each user brings their own Enable Banking app (bring-your-own credentials, free "restricted
// production" mode): its App ID and private key, encrypted with BANK_SYNC_ENCRYPTION_KEY.
// A connection is one bank authorization (an Enable Banking session); each Clair account fed
// by it has a link row. See src/lib/server/bank-sync/.

/** One bank account of an Enable Banking session, as stored for the account picker. */
export interface BankSessionAccount {
	uid: string;
	identificationHash: string | null;
	name: string | null; // the account holder's name (Berlin Group), not the account's
	currency: string | null;
	ibanLast4: string | null; // never the full IBAN
	product?: string | null; // the bank's product name, e.g. "CUENTA NÓMINA"
	details?: string | null;
	cashAccountType?: string | null; // ISO 20022: CACC, SVGS, CARD…
	usage?: string | null; // PRIV | ORGA
	// Read while the user is at the callback, so the picker can show it.
	balance?: { amount: number; currency: string; date: string | null } | null;
}

/** What the last Sync now did, shown on the account's bank sync card. */
export interface BankSyncSummary {
	/** 'history' = everything the bank gives; 'incremental' = since the last sync. */
	mode?: 'incremental' | 'history';
	/** Oldest booking day in this sync (yyyy-MM-dd). */
	oldest?: string | null;
	fetched: number;
	imported: number;
	updated: number;
	flagged: number;
	duplicates: number;
	uploadId: string;
}

export const bankSyncCredentials = coreSchema.table('bank_sync_credentials', {
	id: text('id')
		.primaryKey()
		.$defaultFn(() => crypto.randomUUID()),
	// userId references auth.user.id — enforced at app layer (cross-schema)
	userId: text('user_id').notNull().unique(),
	appId: text('app_id').notNull(),
	// AES-256-GCM, `iv.tag.ciphertext` in base64 (bank-sync/crypto.ts). Never sent to the client.
	privateKeyEnc: text('private_key_enc').notNull(),
	environment: bankSyncEnvironmentEnum('environment').default('production').notNull(),
	verifiedAt: timestamp('verified_at'),
	createdAt: timestamp('created_at').defaultNow().notNull(),
	updatedAt: timestamp('updated_at').defaultNow().notNull()
});

export const bankConnections = coreSchema.table('bank_connections', {
	id: text('id')
		.primaryKey()
		.$defaultFn(() => crypto.randomUUID()),
	// userId references auth.user.id — whose credentials and whose bank login
	userId: text('user_id').notNull(),
	workspaceId: text('workspace_id')
		.notNull()
		.references(() => workspaces.id, { onDelete: 'cascade' }),
	aspspName: text('aspsp_name').notNull(),
	aspspCountry: text('aspsp_country').notNull(),
	sessionId: text('session_id').notNull(),
	status: bankConnectionStatusEnum('status').default('active').notNull(),
	validUntil: timestamp('valid_until'),
	lastError: text('last_error'),
	createdAt: timestamp('created_at').defaultNow().notNull()
});

export const bankAccountLinks = coreSchema.table('bank_account_links', {
	id: text('id')
		.primaryKey()
		.$defaultFn(() => crypto.randomUUID()),
	bankAccountId: text('bank_account_id')
		.notNull()
		.unique()
		.references(() => bankAccounts.id, { onDelete: 'cascade' }),
	connectionId: text('connection_id')
		.notNull()
		.references(() => bankConnections.id, { onDelete: 'cascade' }),
	// The account's id within the session (`uid`): changes on every reconnect.
	accountUid: text('account_uid').notNull(),
	// Stable across sessions: how a reconnect finds the same account again.
	identificationHash: text('identification_hash'),
	// The bank account as the bank describes it (from the session or /details).
	product: text('product'),
	cashAccountType: text('cash_account_type'),
	ibanLast4: text('iban_last4'), // the bank account's, which the Clair account may lack
	// The balance the bank reported at the last connect or sync, and its date.
	lastBalance: numeric('last_balance', { precision: 15, scale: 4 }),
	lastBalanceDate: timestamp('last_balance_date', { mode: 'date' }),
	lastSyncSummary: jsonb('last_sync_summary').$type<BankSyncSummary>(),
	// The oldest booking day the bank has ever returned: how far its history goes.
	historyFrom: timestamp('history_from', { mode: 'date' }),
	// Last booking day the bank has given us; the next sync starts a few days before it.
	syncedThrough: timestamp('synced_through', { mode: 'date' }),
	lastSyncedAt: timestamp('last_synced_at'),
	createdAt: timestamp('created_at').defaultNow().notNull()
});

// A bank authorization in flight: the random `state` sent to Enable Banking is only in the
// redirect, this table keeps its SHA-256 (same pattern as invites). One use, short-lived.
export const bankAuthRequests = coreSchema.table('bank_auth_requests', {
	id: text('id')
		.primaryKey()
		.$defaultFn(() => crypto.randomUUID()),
	stateHash: text('state_hash').notNull().unique(),
	// userId references auth.user.id — enforced at app layer
	userId: text('user_id').notNull(),
	workspaceId: text('workspace_id')
		.notNull()
		.references(() => workspaces.id, { onDelete: 'cascade' }),
	bankAccountId: text('bank_account_id')
		.notNull()
		.references(() => bankAccounts.id, { onDelete: 'cascade' }),
	aspspName: text('aspsp_name').notNull(),
	aspspCountry: text('aspsp_country').notNull(),
	// What to do once back: just link, or fetch / preview the older history while the bank allows.
	purpose: bankAuthPurposeEnum('purpose').default('connect').notNull(),
	// Set once the bank sent the user back and the session exists: the callback page then
	// asks which bank account feeds the Clair account (when the session has more than one).
	connectionId: text('connection_id').references(() => bankConnections.id, {
		onDelete: 'cascade'
	}),
	// The session's accounts, masked (Enable Banking returns their details only once).
	sessionAccounts: jsonb('session_accounts').$type<BankSessionAccount[]>(),
	expiresAt: timestamp('expires_at').notNull(),
	usedAt: timestamp('used_at'),
	createdAt: timestamp('created_at').defaultNow().notNull()
});

// ─── Joint accounts ────────────────────────────────────────────────────────
// Whose money an account is, as opposed to who can see it (`visibility`). Each member carries a
// share of the account's spending and income; `share` null on every member = equal split (1/n).
// When shares are set, every member has one and they add up to 1 (API-enforced). An account with
// no member rows is 100% its owner's. A member other than the owner implies `visibility='full'`.

export const bankAccountMembers = coreSchema.table(
	'bank_account_members',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		bankAccountId: text('bank_account_id')
			.notNull()
			.references(() => bankAccounts.id, { onDelete: 'cascade' }),
		// userId references auth.user.id — enforced at app layer (cross-schema)
		userId: text('user_id').notNull(),
		share: numeric('share', { precision: 5, scale: 4 }),
		createdAt: timestamp('created_at').defaultNow().notNull()
	},
	(t) => [
		uniqueIndex('bank_account_members_account_user_idx').on(t.bankAccountId, t.userId),
		check(
			'bank_account_members_share_chk',
			sql`${t.share} IS NULL OR (${t.share} >= 0 AND ${t.share} <= 1)`
		)
	]
);

// ─── CSV uploads ───────────────────────────────────────────────────────────

/** Which change a re-imported row applied to an existing transaction. */
export type UploadOutcomeChange = 'status' | 'desc' | 'enrichment';

/**
 * Per-upload record of which transactions this import touched, so the UI can
 * deep-link to exactly the rows that were inserted / updated / already present.
 * Inserted rows are also discoverable via `transactions.csvUploadId`, but
 * updated/duplicate rows belong to prior uploads and must be captured here.
 */
export interface UploadOutcome {
	insertedIds: string[];
	updatedIds: { id: string; change: UploadOutcomeChange }[];
	duplicateIds: string[];
}

export const csvUploads = coreSchema.table('csv_uploads', {
	id: text('id')
		.primaryKey()
		.$defaultFn(() => crypto.randomUUID()),
	bankAccountId: text('bank_account_id')
		.notNull()
		.references(() => bankAccounts.id, { onDelete: 'cascade' }),
	// userId references auth.user.id — enforced at app layer
	userId: text('user_id').notNull(),
	// A file's name, or a label like "Bank sync 2026-12-27" when `source` is 'bank_sync'.
	filename: text('filename').notNull(),
	source: uploadSourceEnum('source').default('file').notNull(),
	bankProfileId: text('bank_profile_id').notNull(),
	rowCount: integer('row_count').notNull(),
	importedCount: integer('imported_count').notNull(),
	duplicateCount: integer('duplicate_count').notNull(),
	flaggedCount: integer('flagged_count').notNull(),
	statusUpdates: integer('status_updates').default(0).notNull(),
	openingBalance: numeric('opening_balance', { precision: 15, scale: 4 }),
	dateRangeFrom: timestamp('date_range_from', { mode: 'date' }),
	dateRangeTo: timestamp('date_range_to', { mode: 'date' }),
	// Per-row import outcomes for transparency / deep-linking (null on older uploads).
	outcome: jsonb('outcome').$type<UploadOutcome>(),
	uploadedAt: timestamp('uploaded_at').defaultNow().notNull()
});

// ─── Transactions ──────────────────────────────────────────────────────────

export const transactions = coreSchema.table(
	'transactions',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		bankAccountId: text('bank_account_id')
			.notNull()
			.references(() => bankAccounts.id, { onDelete: 'cascade' }),
		csvUploadId: text('csv_upload_id').references(() => csvUploads.id, { onDelete: 'set null' }),
		externalId: text('external_id'),
		// The bank's id for the row as Enable Banking reports it (`entry_reference`). Kept apart
		// from `externalId` on purpose: dedup treats two different external ids as different rows,
		// which would split a file row from its synced twin. See classifyBatch in dedup.ts.
		providerRef: text('provider_ref'),

		accountingDate: timestamp('accounting_date', { mode: 'date' }).notNull(),
		valueDate: timestamp('value_date', { mode: 'date' }),

		// Net signed effect on the balance (gross − fee). Drives all balance/P&L aggregations.
		amount: numeric('amount', { precision: 15, scale: 4 }).notNull(),
		// Fee/commission portion, stored as a non-negative value in `currency`. A fee is always
		// a cost: net `amount` = gross − fee. Gross is derivable as `amount + fee`.
		fee: numeric('fee', { precision: 15, scale: 4 }).default('0').notNull(),
		// Tax withheld by the bank, in `currency` (e.g. on dividends and interest). Like `fee` it is
		// already part of net `amount` = gross − fee − tax. Signed: negative is a tax refund.
		tax: numeric('tax', { precision: 15, scale: 4 }).default('0').notNull(),
		currency: text('currency').notNull(),
		amountEur: numeric('amount_eur', { precision: 15, scale: 4 }),
		amountOriginal: numeric('amount_original', { precision: 15, scale: 4 }),
		currencyOriginal: text('currency_original'),

		description: text('description').notNull(),
		creditorName: text('creditor_name'),
		debtorName: text('debtor_name'),
		// Last 4 digits of the other party's IBAN, when the bank exports it. Never the full IBAN,
		// same as bank_accounts.iban_last4, which it is matched against to link transfers.
		counterpartyIbanLast4: text('counterparty_iban_last4'),

		// Bank-file value exactly as imported (immutable raw); null when the file had no category
		category: text('category'),
		// AI guess — the only auto-generated category. Written by autoTagUpload; never touched on re-upload
		categoryAI: text('category_ai'),
		// Pairs with categoryAI — the AI's confidence in that guess
		categoryConfidence: numeric('category_confidence', { precision: 4, scale: 3 }),
		// Set when the AI actually answered for this row (tagged OR skipped as low-confidence).
		// Null ⇔ never seen by the model (AI unconfigured/unreachable at import) — drives the
		// "auto-tag untagged transactions" CTA, which only offers rows the AI has never tried.
		aiTagAttemptedAt: timestamp('ai_tag_attempted_at'),

		// User corrections — never overwritten on re-upload
		categoryOverride: text('category_override'),
		// categoryOverrideById references auth.user.id — enforced at app layer
		categoryOverrideById: text('category_override_by_id'),

		// Cross-cutting cost bucket (e.g. "Trip to Perú") that spans many categories.
		// Stored as a label like `category`; the registry lives in `cost_groups`. Unlike
		// category there is no raw/AI split — the only source is the user (in-app or import).
		costGroup: text('cost_group'),
		// costGroupById references auth.user.id — enforced at app layer
		costGroupById: text('cost_group_by_id'),

		notes: text('notes'),
		city: text('city'),
		tags: text('tags').array().default([]).notNull(),

		// Transfer linking — self-referential; set via UPDATE after insert
		isTransfer: boolean('is_transfer').default(false).notNull(),
		transferCounterpartId: text('transfer_counterpart_id'), // → transactions.id
		// transferLinkedById references auth.user.id — enforced at app layer
		transferLinkedById: text('transfer_linked_by_id'),
		transferLinkedAt: timestamp('transfer_linked_at'),

		// FX — populated at import time from the bank CSV type column
		// true for rows that represent a currency exchange (e.g. Revolut 'Cambio')
		isFxCandidate: boolean('is_fx_candidate').default(false).notNull(),
		// conversionId → core.currency_conversions.id. NOTE: this is a rate-window tag set on
		// EVERY foreign row by propagateRateToAccount — NOT conversion-leg membership. Use
		// conversionCounterpartId (below) to tell whether a row is an actual conversion leg.
		conversionId: text('conversion_id'),
		// Conversion linking — self-referential, set on BOTH legs when a conversion is created
		// (mirrors transferCounterpartId). Non-null ⇔ this row is a settled conversion leg. → transactions.id
		conversionCounterpartId: text('conversion_counterpart_id'),
		// User opt-out: when true, automatic conversion detection ignores this row (set when the
		// user rejects/unlinks an auto-detected pair, so re-imports don't recreate it). Cleared
		// when the user manually links the row as a conversion.
		fxDetectionExcluded: boolean('fx_detection_excluded').default(false).notNull(),
		// Locked exchange rate used to compute amountEur (foreign-currency / EUR)
		exchangeRate: numeric('exchange_rate', { precision: 14, scale: 6 }),

		// Original file row position (0-based, set on CSV import; null for manual/cron entries).
		// Use for round-trip export ordering: ORDER BY accountingDate DESC, originalOrder ASC.
		originalOrder: integer('original_order'),

		// System flags
		isOpeningBalance: boolean('is_opening_balance').default(false).notNull(),
		// payerUserId references auth.user.id — enforced at app layer
		payerUserId: text('payer_user_id').notNull(),

		status: transactionStatusEnum('status').default('posted').notNull(),
		syncSource: syncSourceEnum('sync_source').default('csv_upload').notNull(),

		createdAt: timestamp('created_at').defaultNow().notNull(),
		updatedAt: timestamp('updated_at').defaultNow().notNull()
	},
	(t) => [
		uniqueIndex('transactions_dedup_idx').on(t.bankAccountId, t.externalId),
		index('transactions_provider_ref_idx')
			.on(t.bankAccountId, t.providerRef)
			.where(sql`${t.providerRef} IS NOT NULL`),
		index('transactions_accounting_date_idx').on(t.bankAccountId, t.accountingDate),
		index('transactions_transfer_idx').on(t.transferCounterpartId),
		index('transactions_conversion_idx').on(t.conversionId)
	]
);

// ─── Per-transaction member shares ─────────────────────────────────────────
// Overrides the account's split for one transaction (e.g. a purchase on the joint card that is
// only one member's). When a transaction has rows here they cover every member who has a share
// and add up to 1 (API-enforced); a member without a row has 0. See effectiveShare() in
// $lib/shares.ts and its SQL twin in queries.ts.

export const transactionShares = coreSchema.table(
	'transaction_shares',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		transactionId: text('transaction_id')
			.notNull()
			.references(() => transactions.id, { onDelete: 'cascade' }),
		// userId references auth.user.id — enforced at app layer
		userId: text('user_id').notNull(),
		share: numeric('share', { precision: 5, scale: 4 }).notNull(),
		createdAt: timestamp('created_at').defaultNow().notNull()
	},
	(t) => [
		uniqueIndex('transaction_shares_tx_user_idx').on(t.transactionId, t.userId),
		check('transaction_shares_share_chk', sql`${t.share} >= 0 AND ${t.share} <= 1`)
	]
);

// ─── Transaction links ─────────────────────────────────────────────────────
// Obsidian-style relations between transactions: an inflow (`from`) that pays back part or all of
// an outflow (`to`), in the same account or another, any currency. `amount` is the part of `from`
// given to `to`, in `from`'s currency (null = all of it). Many-to-many: one Bizum can cover a dinner
// and two taxis; one dinner can be paid back by three friends. Reports count the outflow at its net
// amount and the inflow only for what isn't allocated (`reportedEurSql`). Balances never change.

export const transactionLinks = coreSchema.table(
	'transaction_links',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		workspaceId: text('workspace_id')
			.notNull()
			.references(() => workspaces.id),
		fromTxId: text('from_tx_id')
			.notNull()
			.references(() => transactions.id, { onDelete: 'cascade' }),
		toTxId: text('to_tx_id')
			.notNull()
			.references(() => transactions.id, { onDelete: 'cascade' }),
		type: transactionLinkTypeEnum('type').notNull(),
		amount: numeric('amount', { precision: 15, scale: 4 }),
		// createdById references auth.user.id — enforced at app layer
		createdById: text('created_by_id').notNull(),
		createdAt: timestamp('created_at').defaultNow().notNull()
	},
	(t) => [
		uniqueIndex('transaction_links_pair_idx').on(t.fromTxId, t.toTxId),
		index('transaction_links_to_idx').on(t.toTxId),
		check('transaction_links_not_self_chk', sql`${t.fromTxId} <> ${t.toTxId}`),
		check('transaction_links_amount_chk', sql`${t.amount} IS NULL OR ${t.amount} > 0`)
	]
);

// ─── Securities ────────────────────────────────────────────────────────────
// What a broker row bought, sold or paid out, one row per transaction. The transaction holds the
// cash side; this holds the asset side. `price` is the execution price, not a market value.

export const transactionSecurities = coreSchema.table(
	'transaction_securities',
	{
		transactionId: text('transaction_id')
			.primaryKey()
			.references(() => transactions.id, { onDelete: 'cascade' }),
		eventType: securityEventEnum('event_type').notNull(),
		isin: text('isin'),
		name: text('name').notNull(),
		assetClass: text('asset_class'), // as exported, e.g. 'STOCK'
		// Always positive. On a buy/sell: the quantity traded. On a dividend: the quantity HELD,
		// so only buys and sells may be added up into a position.
		shares: numeric('shares', { precision: 20, scale: 10 }),
		price: numeric('price', { precision: 20, scale: 10 }) // per share, in the row's currency
	},
	(t) => [index('transaction_securities_isin_idx').on(t.isin)]
);

// ─── Recurring inflow streams ──────────────────────────────────────────────
// The same payer arriving on a regular cadence with a stable amount (#91), detected by
// `refreshStreamSuggestions` and decided by the user: income (a payslip) or a transfer (money from
// an account Clair doesn't hold). Rows aren't linked to a stream: a stream matches its rows by
// `matchKey` (`streamKey()` in server/recurring-streams.ts), so new imports pick up the decision.

export const recurringStreams = coreSchema.table(
	'recurring_streams',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		workspaceId: text('workspace_id')
			.notNull()
			.references(() => workspaces.id),
		bankAccountId: text('bank_account_id')
			.notNull()
			.references(() => bankAccounts.id, { onDelete: 'cascade' }),
		matchKey: text('match_key').notNull(),
		// The latest payment's description, for display
		label: text('label').notNull(),
		// Suggested while `status = 'suggested'` (null = no hint), the user's choice once decided
		kind: streamKindEnum('kind'),
		status: streamStatusEnum('status').default('suggested').notNull(),
		// Income-kind category the confirmed income rows get (as their categoryOverride)
		categoryLabel: text('category_label'),
		cadence: text('cadence').notNull(), // StreamCadence
		occurrences: integer('occurrences').notNull(),
		medianAmount: numeric('median_amount', { precision: 15, scale: 4 }).notNull(),
		currency: text('currency').notNull(),
		dayOfMonth: integer('day_of_month'),
		firstSeen: timestamp('first_seen', { mode: 'date' }).notNull(),
		lastSeen: timestamp('last_seen', { mode: 'date' }).notNull(),
		// decidedById references auth.user.id — enforced at app layer
		decidedById: text('decided_by_id'),
		decidedAt: timestamp('decided_at'),
		createdAt: timestamp('created_at').defaultNow().notNull(),
		updatedAt: timestamp('updated_at').defaultNow().notNull()
	},
	(t) => [uniqueIndex('recurring_streams_account_key_idx').on(t.bankAccountId, t.matchKey)]
);

// ─── Currency conversions ───────────────────────────────────────────────────
// Records each cross-currency funding event (e.g. EUR → SEK top-up).
// Used as the source of truth for exchange rates applied to foreign-currency
// transactions. Each conversion covers all transactions on `toAccount` from
// `effectiveFrom` up to the next conversion's `effectiveFrom`.

export const currencyConversions = coreSchema.table(
	'currency_conversions',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		workspaceId: text('workspace_id')
			.notNull()
			.references(() => workspaces.id),
		fromAccountId: text('from_account_id')
			.notNull()
			.references(() => bankAccounts.id, { onDelete: 'cascade' }),
		toAccountId: text('to_account_id')
			.notNull()
			.references(() => bankAccounts.id, { onDelete: 'cascade' }),
		fromAmount: numeric('from_amount', { precision: 18, scale: 4 }).notNull(),
		toAmount: numeric('to_amount', { precision: 18, scale: 4 }).notNull(),
		exchangeRate: numeric('exchange_rate', { precision: 14, scale: 6 }).notNull(),
		effectiveFrom: timestamp('effective_from').notNull(),
		confidence: conversionConfidenceEnum('confidence').notNull().default('auto'),
		fromTransactionId: text('from_transaction_id'),
		toTransactionId: text('to_transaction_id'),
		createdAt: timestamp('created_at').notNull().defaultNow()
	},
	(t) => [index('currency_conversions_to_account_idx').on(t.toAccountId, t.effectiveFrom)]
);

// ─── Categories ────────────────────────────────────────────────────────────

export const categories = coreSchema.table(
	'categories',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		workspaceId: text('workspace_id')
			.notNull()
			.references(() => workspaces.id),
		// Self-referential: null = top-level category; set = subcategory (max 1 level)
		parentId: text('parent_id'),
		name: text('name').notNull(),
		color: text('color').default('#6b7280').notNull(),
		// Reporting kind. Always set on top-level categories (API-enforced); on a subcategory
		// null = "same as parent". Effective kind: own ?? parent ?? 'expense' (effectiveKind()).
		kind: categoryKindEnum('kind'),
		sortOrder: integer('sort_order').default(0).notNull(),
		createdAt: timestamp('created_at').defaultNow().notNull()
	},
	// A category name is a workspace-wide label (transactions reference it by text, so two
	// same-named categories would be an ambiguous label). Unique per workspace, across levels.
	(t) => [
		uniqueIndex('categories_workspace_name_idx').on(t.workspaceId, t.name),
		// A top-level category must carry a kind; only subcategories may inherit (null).
		check('categories_top_level_kind_chk', sql`${t.parentId} IS NOT NULL OR ${t.kind} IS NOT NULL`)
	]
);

// ─── Cost groups ───────────────────────────────────────────────────────────
// Cross-cutting cost buckets (e.g. "Trip to Perú", "Work expenses") that span many
// categories. A view-only lens: assigning a transaction to a cost group changes no
// totals. Flat (no hierarchy). Like categories, transactions reference these by name
// (text label), not by id — the id/color/sortOrder here back the settings manager.

export const costGroups = coreSchema.table(
	'cost_groups',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		workspaceId: text('workspace_id')
			.notNull()
			.references(() => workspaces.id),
		name: text('name').notNull(),
		color: text('color').default('#6b7280').notNull(),
		sortOrder: integer('sort_order').default(0).notNull(),
		createdAt: timestamp('created_at').defaultNow().notNull()
	},
	// A cost-group name is a workspace-wide label (referenced by text on transactions).
	(t) => [uniqueIndex('cost_groups_workspace_name_idx').on(t.workspaceId, t.name)]
);

export const costGroupsRelations = relations(costGroups, ({ one }) => ({
	workspace: one(workspaces, { fields: [costGroups.workspaceId], references: [workspaces.id] })
}));

// ─── CSV column mappings ───────────────────────────────────────────────────

export const csvColumnMappings = coreSchema.table(
	'csv_column_mappings',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		workspaceId: text('workspace_id')
			.notNull()
			.references(() => workspaces.id),
		columnKey: text('column_key').notNull(),
		columnLabel: text('column_label').notNull(),
		sortOrder: integer('sort_order').notNull(),
		enabled: boolean('enabled').default(true).notNull()
	},
	(table) => [uniqueIndex('csv_col_map_workspace_key_uidx').on(table.workspaceId, table.columnKey)]
);

// ─── Relations ─────────────────────────────────────────────────────────────
// Cross-schema relations (touching authUser) use Drizzle relation API without
// a DB-level FK. This is fine — relations are used only by the query builder.

export const workspacesRelations = relations(workspaces, ({ one, many }) => ({
	owner: one(authUser, { fields: [workspaces.ownerId], references: [authUser.id] }),
	bankAccounts: many(bankAccounts),
	categories: many(categories),
	csvColumnMappings: many(csvColumnMappings),
	invites: many(invites),
	members: many(workspaceMembers),
	currencyConversions: many(currencyConversions)
}));

export const bankAccountsRelations = relations(bankAccounts, ({ one, many }) => ({
	owner: one(authUser, { fields: [bankAccounts.ownerUserId], references: [authUser.id] }),
	workspace: one(workspaces, { fields: [bankAccounts.workspaceId], references: [workspaces.id] }),
	transactions: many(transactions),
	csvUploads: many(csvUploads),
	conversionsFrom: many(currencyConversions, { relationName: 'ConversionFromAccount' }),
	conversionsTo: many(currencyConversions, { relationName: 'ConversionToAccount' })
}));

export const csvUploadsRelations = relations(csvUploads, ({ one, many }) => ({
	bankAccount: one(bankAccounts, {
		fields: [csvUploads.bankAccountId],
		references: [bankAccounts.id]
	}),
	uploadedBy: one(authUser, { fields: [csvUploads.userId], references: [authUser.id] }),
	transactions: many(transactions)
}));

export const transactionsRelations = relations(transactions, ({ one, many }) => ({
	bankAccount: one(bankAccounts, {
		fields: [transactions.bankAccountId],
		references: [bankAccounts.id]
	}),
	csvUpload: one(csvUploads, {
		fields: [transactions.csvUploadId],
		references: [csvUploads.id]
	}),
	payer: one(authUser, { fields: [transactions.payerUserId], references: [authUser.id] }),
	counterpart: one(transactions, {
		fields: [transactions.transferCounterpartId],
		references: [transactions.id],
		relationName: 'TransferPair'
	}),
	counterpartOf: many(transactions, { relationName: 'TransferPair' }),
	security: one(transactionSecurities, {
		fields: [transactions.id],
		references: [transactionSecurities.transactionId]
	})
}));

export const categoriesRelations = relations(categories, ({ one, many }) => ({
	workspace: one(workspaces, { fields: [categories.workspaceId], references: [workspaces.id] }),
	parent: one(categories, {
		fields: [categories.parentId],
		references: [categories.id],
		relationName: 'CategoryParent'
	}),
	children: many(categories, { relationName: 'CategoryParent' })
}));

export const csvColumnMappingsRelations = relations(csvColumnMappings, ({ one }) => ({
	workspace: one(workspaces, {
		fields: [csvColumnMappings.workspaceId],
		references: [workspaces.id]
	})
}));

export const currencyConversionsRelations = relations(currencyConversions, ({ one }) => ({
	workspace: one(workspaces, {
		fields: [currencyConversions.workspaceId],
		references: [workspaces.id]
	}),
	fromAccount: one(bankAccounts, {
		fields: [currencyConversions.fromAccountId],
		references: [bankAccounts.id],
		relationName: 'ConversionFromAccount'
	}),
	toAccount: one(bankAccounts, {
		fields: [currencyConversions.toAccountId],
		references: [bankAccounts.id],
		relationName: 'ConversionToAccount'
	})
}));

export const workspaceMembersRelations = relations(workspaceMembers, ({ one }) => ({
	workspace: one(workspaces, {
		fields: [workspaceMembers.workspaceId],
		references: [workspaces.id]
	}),
	user: one(authUser, { fields: [workspaceMembers.userId], references: [authUser.id] })
}));

export const invitesRelations = relations(invites, ({ one }) => ({
	workspace: one(workspaces, { fields: [invites.workspaceId], references: [workspaces.id] }),
	invitedBy: one(authUser, { fields: [invites.invitedById], references: [authUser.id] })
}));

// Cross-schema inverse: authUser many-sides for all core references.
// Defined here (not in auth.schema.ts) to keep auth schema auto-regenerable.
export const userRelations = relations(authUser, ({ many }) => ({
	ownedWorkspaces: many(workspaces),
	bankAccounts: many(bankAccounts),
	csvUploads: many(csvUploads),
	paidTransactions: many(transactions),
	invitesSent: many(invites),
	workspaceMemberships: many(workspaceMembers)
}));

export const bankConnectionsRelations = relations(bankConnections, ({ many }) => ({
	links: many(bankAccountLinks)
}));

export const bankAccountLinksRelations = relations(bankAccountLinks, ({ one }) => ({
	connection: one(bankConnections, {
		fields: [bankAccountLinks.connectionId],
		references: [bankConnections.id]
	}),
	bankAccount: one(bankAccounts, {
		fields: [bankAccountLinks.bankAccountId],
		references: [bankAccounts.id]
	})
}));

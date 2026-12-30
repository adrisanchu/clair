import type { SecurityEvent } from '$lib/constants/securities.js';

// ─── Adaptive detection types ──────────────────────────────────────────────

export type SemanticField =
	| 'date'
	| 'valueDate'
	| 'amount'
	| 'debit'
	| 'credit'
	| 'description'
	| 'currency'
	| 'localAmount'
	| 'balance'
	| 'status'
	| 'type'
	| 'fee'
	| 'category'
	| 'costGroup'
	| 'city'
	| 'notes';

export interface FieldDetection {
	value: string | null;
	confidence: number; // 0–1
	candidatesTried?: string[];
}

export interface DetectionMeta {
	usedAdaptive: boolean;
	detectedDelimiter: FieldDetection;
	detectedEncoding: FieldDetection;
	detectedSkipRows: FieldDetection;
	detectedDateFormat: FieldDetection;
	columnMappingDetails: Record<SemanticField, FieldDetection>;
	overallConfidence: number; // mean of field confidences
	warnings: string[];
}

// ─── Bank profile types ────────────────────────────────────────────────────

export interface BankParserProfile {
	fileType: 'csv' | 'xlsx';
	bankProfileId: string;
	displayName: string;
	encoding: string; // 'utf-8' | 'iso-8859-1'
	delimiter: string; // ',' | ';'
	skipRows: number; // metadata rows before the header row
	dateColumn: string; // accounting date / start date
	// Preferred/common date-fns format for this bank's export ('yyyy-MM-dd HH:mm:ss' | 'dd/MM/yyyy'…).
	// A hint, not a guarantee: the parser detects the format actually used by dateColumn at parse
	// time (resolveDateFormat), so a re-saved export in a different but consistent format still parses.
	dateFormat: string;
	valueDateColumn: string | null; // settlement/end date (empty for PENDING rows)
	amountColumn: string | null; // signed amount; null when debit/credit split
	// Decimal separator the export always uses, for banks locked to one locale. ',' reads every
	// '.' as a thousands separator ("10.000" → 10000); '.' reads every ',' as one. Omit to let
	// parseAmount() auto-detect per value (fine unless the bank drops decimals on round amounts).
	decimalSeparator?: ',' | '.';
	debitColumn: string | null;
	creditColumn: string | null;
	descriptionColumn: string;
	currencyColumn: string | null;
	localAmountColumn: string | null; // original-currency amount (cross-currency txns)
	balanceColumn: string | null; // running balance (empty for PENDING rows)
	feeColumn: string | null; // fee/commission column in the row's currency (e.g. Revolut 'Comisión')
	// Tax withheld, signed like the export: a negative value lowers the net amount, a positive one
	// is a refund. Only when `amountColumn` is gross of it.
	taxColumn?: string;
	statusColumn: string | null; // e.g. 'COMPLETADO'/'PENDIENTE'
	typeColumn: string | null; // raw transaction type (e.g. Revolut 'Tipo')
	transferTypes: string[]; // typeColumn values that flag a row as a transfer candidate
	fxCandidateTypes: string[]; // typeColumn values that flag a row as a currency exchange candidate
	fxCandidateDescriptionPattern?: RegExp; // fallback: description pattern that flags an FX leg when the type column doesn't
	externalIdColumn?: string; // the bank's own unique id per row — the strongest dedup key
	// Headers that would be auto-detected as a category/notes/city/id column but aren't one.
	ignoredColumns?: string[];
	additionalColumns: string[]; // extra CSV columns consumed by postNormalize hooks (e.g. 'Comisión')
}

/**
 * A BankParserProfile assembled by the adaptive detector rather than declared statically.
 * Structurally identical — compatible with normalizeRow() without any conversion.
 */
export interface ResolvedProfile extends BankParserProfile {
	_isAdaptive: true;
}

/** The asset side of a broker row (see `transaction_securities`). */
export interface SecurityDetails {
	eventType: SecurityEvent;
	isin: string | null;
	name: string;
	assetClass: string | null;
	shares: number | null; // positive; on a dividend, the quantity held
	price: number | null; // execution price per share
}

export interface NormalizedTransaction {
	accountingDate: Date;
	valueDate: Date | null; // null when transaction is pending
	amount: number; // net signed effect on the balance (gross − fee − tax)
	fee: number; // fee/commission portion, non-negative, in `currency`; 0 when none
	tax?: number; // tax withheld, in `currency`; negative = refund; absent = none
	currency: string;
	amountOriginal: number;
	currencyOriginal: string;
	description: string;
	runningBalance: number | null; // null when transaction is pending
	status: 'pending' | 'posted' | 'reverted';
	rawType: string | null; // original type string from CSV
	isTransferCandidate: boolean; // derived from rawType + profile.transferTypes
	isFxCandidate: boolean; // derived from rawType + profile.fxCandidateTypes
	category: string | null; // from CSV if user pre-filled a category column; null otherwise
	costGroup: string | null; // cost bucket label from CSV (e.g. a re-imported Clair export); null otherwise
	city: string | null; // from CSV if user pre-filled a city column; null otherwise
	notes: string | null; // from CSV if user pre-filled a notes column; null otherwise
	internalId: string | null; // Clair transaction id echoed back by an exported+re-imported file; null otherwise
	externalId?: string | null; // the bank's unique id, from profile.externalIdColumn
	// The bank's id for the row from a bank sync (Enable Banking `entry_reference`). Separate from
	// externalId: a file row and its synced twin must still be able to match (dedup.ts).
	providerRef?: string | null;
	counterpartyName?: string | null; // other party of a transfer, when exported separately
	counterpartyIbanLast4?: string | null; // never the full IBAN
	security?: SecurityDetails | null;
	sourceIndex: number; // 0-based position in original file (after skipRows); used for ordering
}

export type DedupAction =
	| 'insert'
	| 'update_status'
	| 'update_desc'
	| 'update_enrichment'
	| 'skip'
	| 'review';

/**
 * Enrichment delta applied on a matched row when the re-imported file carries
 * edited Category / Notes / City values. Only non-empty incoming values that
 * differ from the stored value are present; an absent key means "leave unchanged".
 */
export interface EnrichmentDelta {
	categoryOverride?: string; // effective category changed → written as a human override
	costGroup?: string; // cost group label changed → written directly (single source)
	notes?: string;
	city?: string;
}

export interface DedupResult {
	action: DedupAction;
	existingId?: string;
	// Present when a matched row also carries edited enrichment to apply. Attached to
	// any matching action (skip/update_status/update_desc) — the import loop applies it.
	enrichment?: EnrichmentDelta;
	// A synced row matched a stored row that has no providerRef yet (typically one imported from a
	// file): store the ref, and fill in counterparty / value date it lacks. Never user fields.
	attachRef?: boolean;
	// An earlier sync's review row (same ref) that this row turned out to duplicate: the import
	// removes it, unless the user has touched it. See classifyBatch phase 0c.
	supersedes?: string;
}

export interface UploadSummary {
	imported: number;
	statusUpdates: number;
	duplicates: number;
	flagged: number;
	unresolvedTransfers: import('./../../server/transfer-detector.js').TransferMatch[];
}

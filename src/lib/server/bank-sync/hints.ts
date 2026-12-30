import type { BankSyncProfile } from '$lib/constants/bank-sync.js';
import { caixabankContext } from '$lib/server/parsers/profiles/caixabank_es.js';
import { revolut_eu } from '$lib/server/parsers/profiles/revolut_eu.js';
import type { EbBalance, EbTransaction } from './types.js';

// ─── Per-bank hints for synced rows ────────────────────────────────────────
// The API side of a bank profile: what POST_NORMALIZE is to a file. Everything here is a
// hypothesis from the documented schema until real responses are recorded (see the "API
// sources" section of src/lib/server/parsers/README.md) — adjust it then.

export interface ApiHints {
	/** The row's description. */
	description(tx: EbTransaction): string;
	/** Extra context kept in notes (the CSV path's equivalent column), or null. */
	notes(tx: EbTransaction): string | null;
	/** Matches `bank_transaction_code` (code, sub_code, description joined by '-'). */
	transferCodes: RegExp;
	/** Balance types to anchor the ledger with, best first. Booked ones: Clair counts posted rows. */
	balancePreference: string[];
	/**
	 * Which API date is the row's date. Default 'booking'. 'transaction' for banks whose export
	 * dates a row when it started (Revolut's "Fecha de inicio"), so a synced row lands on the same
	 * day as its file twin.
	 */
	dateField?: 'booking' | 'transaction';
	/** A description that marks a currency exchange leg, when the API carries no type. */
	fxDescriptionPattern?: RegExp;
	/**
	 * Minutes after the bank login during which it shares history older than 90 days, when the
	 * bank is known to be stricter than HISTORY_WINDOW_MIN.
	 */
	historyWindowMin?: number;
}

/**
 * Redsys banks (seen on Bankinter, 2026-12-28) prefix the remittance text with a marker:
 * `/TXT/D|` on debits (debe), `/TXT/H|` on credits (haber). The export has no such prefix, and
 * dedup compares descriptions to tell same-day, same-amount twins apart, so it is stripped.
 */
const REMITTANCE_MARKER = /^\/TXT\/[A-Z]{0,2}\|/;

/** The remittance lines, trimmed, the bank's marker stripped, empties dropped. */
export function remittanceLines(tx: EbTransaction): string[] {
	return (tx.remittance_information ?? [])
		.map((l) => l.trim().replace(REMITTANCE_MARKER, '').trim())
		.filter(Boolean);
}

/** The other party: who got paid on a debit, who paid on a credit. */
export function counterpartyOf(tx: EbTransaction) {
	return tx.credit_debit_indicator === 'DBIT'
		? { name: tx.creditor?.name ?? null, iban: tx.creditor_account?.iban ?? null }
		: { name: tx.debtor?.name ?? null, iban: tx.debtor_account?.iban ?? null };
}

function fallbackDescription(tx: EbTransaction): string {
	return (
		counterpartyOf(tx).name?.trim() ||
		tx.bank_transaction_code?.description?.trim() ||
		tx.reference_number?.trim() ||
		'(no description)'
	);
}

// ISO 20022 credit transfers: issued (ICDT) and received (RCDT).
const ISO_CREDIT_TRANSFER = /\b(ICDT|RCDT)\b/i;
const BOOKED_FIRST = ['CLBD', 'ITBD', 'XPCD', 'CLAV', 'ITAV'];

/** Any bank without its own hints: all remittance lines as the description. */
export const DEFAULT_HINTS: ApiHints = {
	description: (tx) => remittanceLines(tx).join(' ') || fallbackDescription(tx),
	notes: () => null,
	transferCodes: ISO_CREDIT_TRANSFER,
	balancePreference: BOOKED_FIRST
};

export const API_HINTS: Record<BankSyncProfile, ApiHints> = {
	// Revolut (unverified until real responses are recorded): one account per currency pocket,
	// all under the same IBAN. The export dates a row by its start ("Fecha de inicio") and flags
	// exchanges by its type column, which the API lacks: the export profile's description pattern
	// ("Conversión a…", "Exchanged to…") flags them instead.
	revolut_eu: {
		description: (tx) => remittanceLines(tx).join(' ') || fallbackDescription(tx),
		notes: () => null,
		transferCodes: ISO_CREDIT_TRANSFER,
		balancePreference: BOOKED_FIRST,
		dateField: 'transaction',
		fxDescriptionPattern: revolut_eu.fxCandidateDescriptionPattern,
		// Seen 2026-12-29: a SEK pocket's 9-month-old rows came back 2 and 3 minutes after the
		// login, and nothing older than 90 days 9 minutes after it.
		historyWindowMin: 5
	},
	// Bankinter: the export's `Descripción` ("TRANSF NOMIN /…", "RECIBO /…") is expected as the
	// first remittance line; any further lines are context.
	bankinter_es: {
		description: (tx) => remittanceLines(tx)[0] ?? fallbackDescription(tx),
		notes: (tx) => remittanceLines(tx).slice(1).join(' · ') || null,
		transferCodes: ISO_CREDIT_TRANSFER,
		balancePreference: BOOKED_FIRST
	},
	// CaixaBank: the export truncates `Movimiento` to ~17 characters; the API's first remittance
	// line is kept whole. The rest is the export's `Más datos`, with the same noise filter.
	caixabank_es: {
		description: (tx) => remittanceLines(tx)[0] ?? fallbackDescription(tx),
		notes: (tx) =>
			remittanceLines(tx)
				.slice(1)
				.map(caixabankContext)
				.filter((l): l is string => !!l)
				.join(' · ') || null,
		transferCodes: ISO_CREDIT_TRANSFER,
		balancePreference: BOOKED_FIRST
	}
};

export function hintsFor(bankProfileId: string | null | undefined): ApiHints {
	return (bankProfileId && API_HINTS[bankProfileId as BankSyncProfile]) || DEFAULT_HINTS;
}

/** The balance to anchor the ledger to, by the bank's preference, or null. */
export function pickBalance(
	balances: EbBalance[],
	preference: string[]
): { amount: number; currency: string; asOf: string | null } | null {
	for (const type of preference) {
		const b = balances.find((x) => x.balance_type === type);
		const amount = b ? Number(b.balance_amount.amount) : NaN;
		if (b && Number.isFinite(amount))
			return { amount, currency: b.balance_amount.currency, asOf: b.reference_date ?? null };
	}
	return null;
}

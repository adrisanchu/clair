import type { NormalizedTransaction } from '$lib/server/parsers/types.js';
import { preCategorize } from '$lib/server/parsers/pre-categorize.js';
import { counterpartyOf, type ApiHints } from './hints.js';
import type { EbTransaction } from './types.js';

// ─── Enable Banking transaction → NormalizedTransaction ────────────────────
// The bank-sync twin of a file parser: once rows are normalized, dedup, transfers, conversions,
// streams and AI tagging are the same code (server/import/ingest.ts). How API rows differ from
// the bank exports is documented in src/lib/server/parsers/README.md ("API sources").

/** A `yyyy-MM-dd` as UTC midnight: the parsers' convention for date-only rows. */
function dateOnly(day: string | null | undefined): Date | null {
	if (!day || !/^\d{4}-\d{2}-\d{2}/.test(day)) return null;
	return new Date(`${day.slice(0, 10)}T00:00:00Z`);
}

function toStatus(status: EbTransaction['status']): NormalizedTransaction['status'] | null {
	switch (status) {
		case 'BOOK':
			return 'posted';
		case 'PDNG':
		case 'HOLD':
		case 'SCHD':
			return 'pending';
		default:
			return null; // CNCL, RJCT, OTHR: never happened (or unknown) → not imported
	}
}

function ibanLast4(iban: string | null | undefined): string | null {
	const digits = iban?.replace(/\s/g, '') ?? '';
	return digits.length >= 4 ? digits.slice(-4) : null;
}

/**
 * Why an API transaction is not imported, or null when it is. Shown in the preview.
 * - A 0 € row is a card check: a merchant (Uber, a new subscription) authorises zero to confirm
 *   the card works. No money moves, and the banks' exports leave it out (Revolut's does).
 */
export function skipReason(tx: EbTransaction): string | null {
	if (tx.status === 'CNCL' || tx.status === 'RJCT') return 'Cancelled or rejected';
	if (tx.status === 'OTHR') return 'Unknown status';
	if (Math.abs(Number(tx.transaction_amount?.amount)) === 0) return '0 € card check';
	if (!tx.booking_date && !tx.transaction_date && !tx.value_date) return 'No date';
	return null;
}

/**
 * Convert one API transaction. Returns null for a row that must not be imported (cancelled,
 * rejected, no usable date or amount).
 */
export function toNormalized(
	tx: EbTransaction,
	index: number,
	hints: ApiHints
): NormalizedTransaction | null {
	const status = toStatus(tx.status);
	if (!status) return null;

	const accountingDate =
		hints.dateField === 'transaction'
			? (dateOnly(tx.transaction_date) ?? dateOnly(tx.booking_date) ?? dateOnly(tx.value_date))
			: (dateOnly(tx.booking_date) ?? dateOnly(tx.transaction_date) ?? dateOnly(tx.value_date));
	const magnitude = Math.abs(Number(tx.transaction_amount?.amount));
	if (!accountingDate || !Number.isFinite(magnitude)) return null;
	if (magnitude === 0) return null; // a 0 € card check (see skipReason)

	const amount = tx.credit_debit_indicator === 'DBIT' ? -magnitude : magnitude;
	const currency = tx.transaction_amount.currency;

	// A foreign-currency payment: the instructed amount is what it cost in the other currency.
	const instructed = tx.exchange_rate?.instructed_amount;
	const instructedAmount = instructed ? Math.abs(Number(instructed.amount)) : NaN;
	const hasOriginal =
		!!instructed && Number.isFinite(instructedAmount) && instructed.currency !== currency;

	const code = [
		tx.bank_transaction_code?.code,
		tx.bank_transaction_code?.sub_code,
		tx.bank_transaction_code?.description
	]
		.filter(Boolean)
		.join('-');
	const counterparty = counterpartyOf(tx);
	const balanceAfter = tx.balance_after_transaction
		? Number(tx.balance_after_transaction.amount)
		: NaN;
	const description = hints.description(tx);
	const notes = [hints.notes(tx), tx.note?.trim() || null].filter(Boolean).join(' · ') || null;

	const row: NormalizedTransaction = {
		accountingDate,
		valueDate: dateOnly(tx.value_date),
		amount,
		fee: 0, // the API reports the net amount; fees aren't split out
		currency,
		amountOriginal: hasOriginal ? Math.sign(amount) * instructedAmount : amount,
		currencyOriginal: hasOriginal ? instructed!.currency : currency,
		description,
		runningBalance: status === 'posted' && Number.isFinite(balanceAfter) ? balanceAfter : null,
		status,
		rawType: code || null,
		isTransferCandidate: !!code && hints.transferCodes.test(code),
		isFxCandidate: !!hints.fxDescriptionPattern?.test(description),
		category: null,
		costGroup: null,
		city: null,
		notes,
		internalId: null,
		externalId: null,
		providerRef: tx.entry_reference?.trim() || null,
		counterpartyName: counterparty.name?.trim() || null,
		counterpartyIbanLast4: ibanLast4(counterparty.iban), // never the full IBAN
		sourceIndex: index
	};
	return preCategorize(row);
}

/** Convert a sync's rows, dropping the ones that must not be imported. */
export function normalizeAll(txs: EbTransaction[], hints: ApiHints): NormalizedTransaction[] {
	return txs
		.map((tx, i) => toNormalized(tx, i, hints))
		.filter((r): r is NormalizedTransaction => r !== null);
}

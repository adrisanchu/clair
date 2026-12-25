import type { NormalizedTransaction } from './types.js';
import { INCOME_DESCRIPTION_PATTERN } from '$lib/constants/income.js';

/**
 * Lightweight heuristic pre-categorisation pass.
 *
 * For bank profiles that lack a `typeColumn` (e.g. bankinter_es), description-based
 * pattern matching fills the role that the type column plays in profiles like revolut_eu.
 *
 * Income wording wins over everything (#91): an inflow that reads like a payslip, a tax refund,
 * a pension or a benefit is never a transfer candidate, even when the bank's type column or the
 * transfer patterns below say so. Otherwise it only turns `isTransferCandidate` on and never
 * clears a value set by the type column. Returns a new object — never mutates the input.
 */

const TRANSFER_PATTERNS: RegExp[] = [
	/\bTRANS/i, // TRANSF, TRANSF., TRANSFERENCIA, TRANSFERENCIA EMITIDA/RECIBIDA …
	/\bTRASPASO\b/i // Spanish term for inter-account savings transfer
];

/** True for an inflow whose description reads like income (payslip, tax refund, pension…). */
export function looksLikeIncome(
	row: Pick<NormalizedTransaction, 'amount' | 'description'>
): boolean {
	return row.amount > 0 && INCOME_DESCRIPTION_PATTERN.test(row.description);
}

export function preCategorize(row: NormalizedTransaction): NormalizedTransaction {
	if (looksLikeIncome(row)) {
		return row.isTransferCandidate ? { ...row, isTransferCandidate: false } : row;
	}
	if (row.isTransferCandidate) return row; // already flagged via typeColumn — passthrough

	const isTransfer = TRANSFER_PATTERNS.some((re) => re.test(row.description));
	if (!isTransfer) return row;

	return { ...row, isTransferCandidate: true };
}

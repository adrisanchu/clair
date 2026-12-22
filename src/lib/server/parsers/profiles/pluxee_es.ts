import type { BankParserProfile, NormalizedTransaction } from '../types.js';
import { parseAmount, roundAmount } from '../normalizer.js';

/**
 * Pluxee "Tarjeta Restaurante" (meal card). Not a bank, but its export has a running balance
 * and imports like one.
 */
export const pluxee_es: BankParserProfile = {
	fileType: 'xlsx',
	bankProfileId: 'pluxee_es',
	displayName: 'Pluxee (ES)',
	encoding: 'utf-8', // unused for XLSX
	delimiter: '', // unused for XLSX
	// Above the header: card holder details and a balance summary. The header is on Excel row 15,
	// absolute row index 14 (the sheet's used range starts at A2, so don't count from there).
	skipRows: 14,
	dateColumn: 'F. Movimiento', // the day of the purchase
	dateFormat: 'dd/MM/yyyy',
	valueDateColumn: 'Fecha Cargo', // usually the next day
	amountColumn: null,
	// Debito is exported negative, as "(19.50)" when read as text; normalizeRow ignores its sign.
	debitColumn: 'Debito',
	creditColumn: 'Credito', // the monthly CARGA top-up
	descriptionColumn: 'Comercio',
	currencyColumn: null, // EUR only
	localAmountColumn: null,
	balanceColumn: 'Saldo Final', // balance after the row
	feeColumn: null,
	statusColumn: null, // all rows are posted
	typeColumn: 'Tipo', // CONSUMO | CARGA | SALDO
	// A CARGA is paid by the employer: income, with no counterpart account to pair it with.
	transferTypes: [],
	fxCandidateTypes: [],
	// `Movimiento` is folded into the amount by normalizePluxee; `Saldo Inicial` is the previous
	// row's `Saldo Final`, so it adds nothing.
	additionalColumns: ['Movimiento', 'Saldo Inicial']
};

/**
 * POST_NORMALIZE hook. Each row satisfies Saldo Inicial + Debito + Credito + Movimiento =
 * Saldo Final. `Movimiento` has always been 0, but adding it keeps that identity if Pluxee
 * ever uses it (sign as exported, since its meaning is unknown).
 *
 * The SALDO rows (opening and closing summary) have no merchant and a 0 amount, so the
 * strict parser drops them as placeholders before this hook runs.
 */
export function normalizePluxee(
	row: NormalizedTransaction,
	raw: Record<string, string>
): NormalizedTransaction {
	const movimiento = parseAmount(raw['Movimiento'] ?? '');
	if (movimiento === 0) return row;
	const amount = roundAmount(row.amount + movimiento);
	return { ...row, amount, amountOriginal: amount };
}

/**
 * Ordered column names from Excel row 15 (absolute row index 14).
 * Used by detectXLSXProfile() for auto-detection.
 */
export const PLUXEE_ES_HEADER_FINGERPRINT = [
	'F. Movimiento',
	'Fecha Cargo',
	'Comercio',
	'Tipo',
	'Saldo Inicial',
	'Debito',
	'Credito',
	'Movimiento',
	'Saldo Final'
];

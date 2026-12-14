import type { BankParserProfile } from '../types.js';

export const myinvestor_es: BankParserProfile = {
	fileType: 'csv',
	bankProfileId: 'myinvestor_es',
	displayName: 'MyInvestor (ES)',
	encoding: 'utf-8',
	delimiter: ';',
	skipRows: 0,
	dateColumn: 'Fecha de operación',
	dateFormat: 'dd/MM/yyyy',
	valueDateColumn: 'Fecha de valor',
	// Signed amount, Spanish locale: comma decimal ("-1840,73") and a dot thousands separator
	// that appears without decimals ("10.000" = 10000) — hence the explicit decimalSeparator.
	amountColumn: 'Importe',
	decimalSeparator: ',',
	debitColumn: null,
	creditColumn: null,
	descriptionColumn: 'Concepto',
	currencyColumn: 'Divisa',
	localAmountColumn: null,
	balanceColumn: null, // no running balance in the export — the user enters it on upload
	feeColumn: null, // commissions are baked into the amount / appear as separate rows
	statusColumn: null, // all exported rows are posted
	typeColumn: null, // no operation-type column; transfers are caught by preCategorize patterns
	transferTypes: [],
	fxCandidateTypes: [],
	additionalColumns: []
};

/**
 * Fingerprint to auto-detect a MyInvestor CSV from its (`;`-delimited) header row.
 */
export const MYINVESTOR_ES_HEADER_FINGERPRINT =
	'Fecha de operación;Fecha de valor;Concepto;Importe;Divisa';

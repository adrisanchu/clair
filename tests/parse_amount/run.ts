#!/usr/bin/env tsx
/**
 * Pure unit test for parseAmount (parsers/normalizer.ts), plus normalizeRow's debit/credit split. Covers the formats banks use:
 * comma-decimal, dot-thousands, US-style, and currency codes glued to the number
 * (CaixaBankNow's Saldo column: "4.396,07EUR" used to parse as 4.39607), and accounting-style
 * negatives in parentheses.
 *
 * Run: npx tsx tests/parse_amount/run.ts
 */
import type { BankParserProfile } from '../../src/lib/server/parsers/types.js';
import { normalizeRow, parseAmount } from '../../src/lib/server/parsers/normalizer.js';

// [input, expected, profile decimalSeparator hint?]
const cases: Array<[string, number, (',' | '.')?]> = [
	['4.396,07EUR', 4396.07],
	['4.396,07', 4396.07],
	['-18.2', -18.2],
	['-1,056.32', -1056.32],
	['1,234.56', 1234.56],
	['-33,00', -33],
	['€ -12,50', -12.5],
	['', 0],
	['3846.95', 3846.95],
	// Accounting-style negatives, as spreadsheet formats render them (Pluxee's Debito)
	['(19.50)', -19.5],
	['(1,234.50)', -1234.5],
	['(1.234,50)', -1234.5],
	['0.00 ', 0],
	// Profile-pinned locale (BankParserProfile.decimalSeparator), e.g. MyInvestor's "10.000"
	['10.000', 10000, ','],
	['-1.840,73', -1840.73, ','],
	['840,7', 840.7, ','],
	['-1840,73', -1840.73, ','],
	['1,234.56', 1234.56, '.'],
	['-1,056', -1056, '.']
];

let failures = 0;
for (const [input, expected, sep] of cases) {
	const actual = parseAmount(input, sep);
	const ok = Math.abs(actual - expected) < 1e-9;
	if (!ok) failures++;
	const call = sep ? `${JSON.stringify(input)}, '${sep}'` : JSON.stringify(input);
	console.log(`  ${ok ? '✓' : '✗'} parseAmount(${call}) = ${actual}  (expected ${expected})`);
}

// Split debit/credit columns: the column decides the direction, whatever sign the bank exports.
const splitProfile: BankParserProfile = {
	fileType: 'csv',
	bankProfileId: 'split_test',
	displayName: 'Split columns',
	encoding: 'utf-8',
	delimiter: ',',
	skipRows: 0,
	dateColumn: 'Date',
	dateFormat: 'dd/MM/yyyy',
	valueDateColumn: null,
	amountColumn: null,
	debitColumn: 'Debit',
	creditColumn: 'Credit',
	descriptionColumn: 'Desc',
	currencyColumn: null,
	localAmountColumn: null,
	balanceColumn: null,
	feeColumn: null,
	statusColumn: null,
	typeColumn: null,
	transferTypes: [],
	fxCandidateTypes: [],
	additionalColumns: []
};
// [debit, credit, expected amount]
const splitCases: Array<[string, string, number]> = [
	['19.50', '', -19.5],
	['-19.50', '', -19.5],
	['(19.50)', '0.00 ', -19.5],
	['', '170', 170],
	['0.00', '-170', 170]
];
for (const [debit, credit, expected] of splitCases) {
	const row = normalizeRow(
		{ Date: '06/01/2026', Desc: 'x', Debit: debit, Credit: credit },
		splitProfile
	);
	const actual = row?.amount ?? NaN;
	const ok = Math.abs(actual - expected) < 1e-9;
	if (!ok) failures++;
	console.log(
		`  ${ok ? '✓' : '✗'} debit ${JSON.stringify(debit)} / credit ${JSON.stringify(credit)} → ${actual}  (expected ${expected})`
	);
}

console.log(failures === 0 ? '\n✓ PASS — parseAmount\n' : `\n✗ FAIL — ${failures} case(s)\n`);
process.exit(failures === 0 ? 0 : 1);

#!/usr/bin/env tsx
/**
 * Pure unit test for parseAmount (parsers/normalizer.ts). Covers the formats banks use:
 * comma-decimal, dot-thousands, US-style, and currency codes glued to the number
 * (CaixaBankNow's Saldo column: "4.396,07EUR" used to parse as 4.39607), and accounting-style
 * negatives in parentheses.
 *
 * Run: npx tsx tests/parse_amount/run.ts
 */
import { parseAmount } from '../../src/lib/server/parsers/normalizer.js';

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
console.log(failures === 0 ? '\n✓ PASS — parseAmount\n' : `\n✗ FAIL — ${failures} case(s)\n`);
process.exit(failures === 0 ? 0 : 1);

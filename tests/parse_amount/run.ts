#!/usr/bin/env tsx
/**
 * Pure unit test for parseAmount (parsers/normalizer.ts). Covers the formats banks use:
 * comma-decimal, dot-thousands, US-style, and currency codes glued to the number
 * (CaixaBankNow's Saldo column: "4.396,07EUR" used to parse as 4.39607).
 *
 * Run: npx tsx tests/parse_amount/run.ts
 */
import { parseAmount } from '../../src/lib/server/parsers/normalizer.js';

const cases: Array<[string, number]> = [
	['4.396,07EUR', 4396.07],
	['4.396,07', 4396.07],
	['-18.2', -18.2],
	['-1,056.32', -1056.32],
	['1,234.56', 1234.56],
	['-33,00', -33],
	['€ -12,50', -12.5],
	['', 0],
	['3846.95', 3846.95]
];

let failures = 0;
for (const [input, expected] of cases) {
	const actual = parseAmount(input);
	const ok = Math.abs(actual - expected) < 1e-9;
	if (!ok) failures++;
	console.log(
		`  ${ok ? '✓' : '✗'} parseAmount(${JSON.stringify(input)}) = ${actual}  (expected ${expected})`
	);
}
console.log(failures === 0 ? '\n✓ PASS — parseAmount\n' : `\n✗ FAIL — ${failures} case(s)\n`);
process.exit(failures === 0 ? 0 : 1);

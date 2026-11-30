#!/usr/bin/env tsx
/**
 * Bankinter ES parser test.
 * Reads the XLSX export, parses all rows, prints a summary table, and fails (exit 1) on parse
 * errors or when opening + period ≠ closing balance.
 *
 * Run: npx tsx tests/bankinter_parser/run.ts
 */
import { readFileSync } from 'fs';
import { fixturePath } from '../fixtures.js';

const { parseXLSX, getProfile, detectFileDirection } =
	await import('../../src/lib/server/parsers/index.js');

const profile = getProfile('bankinter_es');
if (!profile) throw new Error('bankinter_es profile not found');

const buffer = readFileSync(fixturePath('bankinter_eur_q1-2026.xlsx'));

const { rows, skippedCount, errors } = parseXLSX(buffer, profile);

console.log('\n══════════════════════════════════════════════════════════════════════════════');
console.log(' bankinter_eur_q1-2026.xlsx — parsed rows');
console.log('══════════════════════════════════════════════════════════════════════════════');
for (const r of rows) {
	const date = r.accountingDate.toISOString().split('T')[0];
	const amount = r.amount.toFixed(2).padStart(10);
	const balance =
		r.runningBalance != null ? r.runningBalance.toFixed(2).padStart(10) : '          ';
	const transfer = r.isTransferCandidate ? ' [transfer]' : '';
	const fx = r.isFxCandidate ? ' [fx]' : '';
	console.log(`  ${date}  ${amount}  bal: ${balance}  ${r.description}${transfer}${fx}`);
}

console.log(
	`\n  Total parsed: ${rows.length}  |  Skipped: ${skippedCount}  |  Errors: ${errors.length}`
);

if (errors.length > 0) {
	console.log('\n  Errors:');
	for (const e of errors) {
		console.log(`    ${e}`);
	}
}

// Balance summary
const direction = detectFileDirection(rows);
const firstRow = direction === 'desc' ? rows[rows.length - 1] : rows[0];
const lastRow = direction === 'desc' ? rows[0] : rows[rows.length - 1];
const openingBalance =
	firstRow?.runningBalance != null ? firstRow.runningBalance - firstRow.amount : null;
const closingBalance = lastRow?.runningBalance ?? null;
const periodBalance = rows.reduce((s, r) => s + r.amount, 0);

console.log('\n──────────────────────────────────────────────────────────────────────────────');
console.log(` File direction : ${direction}`);
console.log(` Opening balance: ${openingBalance?.toFixed(2) ?? 'n/a'}`);
console.log(` Period balance : ${periodBalance.toFixed(2)}`);
console.log(` Closing balance: ${closingBalance?.toFixed(2) ?? 'n/a'}`);
let reconciled = false;
if (openingBalance !== null && closingBalance !== null) {
	const check = openingBalance + periodBalance;
	reconciled = Math.abs(check - closingBalance) < 0.01;
	console.log(
		` Reconciliation : ${check.toFixed(2)} (should equal closing) ${reconciled ? '✓' : '✗ MISMATCH'}`
	);
}
console.log();

if (rows.length === 0 || errors.length > 0 || !reconciled) {
	console.error(' ✗ FAIL — no rows, parse errors, or balance does not reconcile');
	process.exit(1);
}

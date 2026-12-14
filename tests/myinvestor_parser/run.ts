#!/usr/bin/env tsx
/**
 * MyInvestor ES parser test (`;`-delimited CSV, Spanish number format, no balance column).
 *
 * Goes through the real `uploadAndParse` entry point with no profile hint, so it also covers
 * auto-detection from the header fingerprint. Asserts that:
 *  - the file is detected as `myinvestor_es` and every real row parses (no skips, no errors);
 *    the account-opening placeholder (empty concept, amount 0) is dropped silently,
 *  - every row is a posted EUR transaction with both dates, a description, no fee and no
 *    running balance (the export has none),
 *  - the dot thousands separator without decimals ("10.000") reads as 10000, not 10,
 *  - the amounts sum to the account's closing cash (it opens at 0),
 *  - identical same-day twins are both kept,
 *  - "Transferencia …" rows are flagged as transfer candidates by preCategorize.
 *
 * Prints only counts and totals (no descriptions) — the fixture is a real export.
 *
 * Run: npx tsx tests/myinvestor_parser/run.ts
 */
import { readFileSync } from 'fs';
import { fixturePath } from '../fixtures.js';

const { uploadAndParse, detectFileDirection } = await import(
	'../../src/lib/server/parsers/index.js'
);

const FIXTURE = 'myinvestor_eur_full-history.csv';
// Pinned to the fixture — update if it is replaced.
const EXPECTED_ROWS = 87; // 88 data lines minus the account-opening placeholder
const EXPECTED_TOTAL = 0.02; // closing cash balance; the account opens at 0
const TWIN = { day: '2026-03-31', amount: 760 }; // listed twice, identical

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
	if (!ok) failures++;
	console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
}

const buffer = readFileSync(fixturePath(FIXTURE));
const file = new File([buffer], FIXTURE, { type: 'text/csv' });
const { profileId, result } = await uploadAndParse(file, null);
const { rows, skippedCount, errors, detectionMeta } = result;

console.log('\n══════════════════════════════════════════════════════════════════════════════');
console.log(` ${FIXTURE} — MyInvestor parser`);
console.log('══════════════════════════════════════════════════════════════════════════════');

// ── Detection & completeness ──────────────────────────────────────────────
check('auto-detected as myinvestor_es', profileId === 'myinvestor_es', `got ${profileId}`);
check('strict profile used (no adaptive fallback)', detectionMeta === null);
check(`parses ${EXPECTED_ROWS} rows`, rows.length === EXPECTED_ROWS, `got ${rows.length}`);
check('no skipped rows (placeholder dropped silently)', skippedCount === 0, `skipped ${skippedCount}`);
check('no parse errors', errors.length === 0, errors.slice(0, 3).join(' | '));

// ── Per-row shape ─────────────────────────────────────────────────────────
const bad = (pred: (r: (typeof rows)[number]) => boolean) => rows.filter((r) => !pred(r)).length;
check('every accounting date is valid', bad((r) => !isNaN(r.accountingDate.getTime())) === 0);
check('every value date is valid', bad((r) => !!r.valueDate && !isNaN(r.valueDate.getTime())) === 0);
check('every amount is a finite non-zero number', bad((r) => Number.isFinite(r.amount) && r.amount !== 0) === 0);
check('every row has a description', bad((r) => r.description.trim().length > 0) === 0);
check('every row is EUR', bad((r) => r.currency === 'EUR') === 0);
check('every row is posted', bad((r) => r.status === 'posted') === 0);
check('no running balance (export has none)', bad((r) => r.runningBalance === null) === 0);
check('no fees split out', bad((r) => r.fee === 0) === 0);
check('file is newest-first', detectFileDirection(rows) === 'desc');

// ── Spanish number format ─────────────────────────────────────────────────
check('"10.000" reads as 10000', rows.some((r) => r.amount === 10000));
check('nothing mis-read as 10', !rows.some((r) => r.amount === 10));
check('comma decimals kept ("-1840,73")', rows.some((r) => r.amount === -1840.73));

const total = rows.reduce((s, r) => s + r.amount, 0);
check(
	`amounts sum to the closing cash (${EXPECTED_TOTAL})`,
	Math.abs(total - EXPECTED_TOTAL) < 0.005,
	`got ${total.toFixed(2)}`
);

// ── Twins & transfers ────────────────────────────────────────────────────
const twins = rows.filter(
	(r) => r.accountingDate.toISOString().startsWith(TWIN.day) && r.amount === TWIN.amount
).length;
check('identical same-day twins both kept', twins === 2, `got ${twins}`);

const transfers = rows.filter((r) => /^transferencia/i.test(r.description));
check(
	'"Transferencia …" rows flagged as transfer candidates',
	transfers.length > 0 && transfers.every((r) => r.isTransferCandidate),
	`${transfers.filter((r) => r.isTransferCandidate).length}/${transfers.length}`
);

console.log('\n──────────────────────────────────────────────────────────────────────────────');
if (failures > 0) {
	console.log(` ${failures} assertion(s) FAILED ✗`);
	process.exit(1);
}
console.log(' All assertions passed ✓\n');

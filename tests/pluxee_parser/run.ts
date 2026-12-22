#!/usr/bin/env tsx
/**
 * Pluxee ES parser test (restaurant card XLSX: header on Excel row 15, split debit/credit
 * columns with debits exported negative, running balance).
 *
 * Goes through the real `uploadAndParse` entry point with no profile hint, so it also covers
 * auto-detection from the header fingerprint. Asserts that:
 *  - the file is detected as `pluxee_es` and every purchase and top-up parses (no skips, no
 *    errors); the opening and closing SALDO summary rows are dropped silently,
 *  - purchases (CONSUMO) are negative and top-ups (CARGA) positive, despite `Debito` being
 *    exported as "(19.50)",
 *  - every row is a posted EUR transaction with both dates and a description, and none is a
 *    transfer candidate,
 *  - the running balance chains row by row, and opening + period = closing,
 *  - identical same-day twins are all kept.
 *
 * Prints only counts and totals (no merchants): the fixture is a real export.
 *
 * Run: npx tsx tests/pluxee_parser/run.ts
 */
import { readFileSync } from 'fs';
import { fixturePath } from '../fixtures.js';

const { uploadAndParse, detectFileDirection } =
	await import('../../src/lib/server/parsers/index.js');

const FIXTURE = 'pluxee_eur_2026-full-year.xlsx';
// Pinned to the fixture — update if it is replaced.
const EXPECTED_PURCHASES = 196;
const EXPECTED_TOPUPS = 11;
const TOPUP_AMOUNT = 170;
const EXPECTED_TOTAL = -93.83;
const OPENING = 112.99;
const CLOSING = 19.16;
const FIRST = { date: '2026-01-06', valueDate: '2026-01-07', amount: -19.5 };
const EXPECTED_TWIN_GROUPS = 11; // same day, amount and merchant, listed more than once

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
	if (!ok) failures++;
	console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
}
const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

const buffer = readFileSync(fixturePath(FIXTURE));
const file = new File([buffer], FIXTURE, {
	type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
});
const { profileId, result } = await uploadAndParse(file, null);
const { rows, skippedCount, errors, detectionMeta, unusedColumns } = result;

console.log('\n══════════════════════════════════════════════════════════════════════════════');
console.log(` ${FIXTURE} — Pluxee parser`);
console.log('══════════════════════════════════════════════════════════════════════════════');

// ── Detection & completeness ──────────────────────────────────────────────
const expectedRows = EXPECTED_PURCHASES + EXPECTED_TOPUPS;
check('auto-detected as pluxee_es', profileId === 'pluxee_es', `got ${profileId}`);
check('strict profile used (no adaptive fallback)', detectionMeta === null);
check(`parses ${expectedRows} rows`, rows.length === expectedRows, `got ${rows.length}`);
check(
	'no skipped rows (SALDO rows dropped silently)',
	skippedCount === 0,
	`skipped ${skippedCount}`
);
check('no parse errors', errors.length === 0, errors.slice(0, 3).join(' | '));
check('no unused columns', unusedColumns.length === 0, unusedColumns.join(', '));
check(
	'no SALDO row imported',
	rows.every((r) => r.rawType !== 'SALDO')
);

// ── Per-row shape ─────────────────────────────────────────────────────────
const bad = (pred: (r: (typeof rows)[number]) => boolean) => rows.filter((r) => !pred(r)).length;
check('every value date is set', bad((r) => r.valueDate !== null) === 0);
check('every row has a description', bad((r) => r.description.trim().length > 0) === 0);
check('every row is posted EUR', bad((r) => r.status === 'posted' && r.currency === 'EUR') === 0);
check('no row is a transfer candidate', bad((r) => !r.isTransferCandidate) === 0);
check('every row has a running balance', bad((r) => r.runningBalance !== null) === 0);

// ── Signs ─────────────────────────────────────────────────────────────────
const purchases = rows.filter((r) => r.rawType === 'CONSUMO');
const topups = rows.filter((r) => r.rawType === 'CARGA');
check(
	`${EXPECTED_PURCHASES} purchases, all negative`,
	purchases.length === EXPECTED_PURCHASES && purchases.every((r) => r.amount < 0),
	`${purchases.filter((r) => r.amount < 0).length}/${purchases.length}`
);
check(
	`${EXPECTED_TOPUPS} top-ups of +${TOPUP_AMOUNT}`,
	topups.length === EXPECTED_TOPUPS && topups.every((r) => r.amount === TOPUP_AMOUNT),
	`${topups.length} top-ups`
);
const first = rows[0];
check(
	`first purchase on ${FIRST.date}, charged ${FIRST.valueDate}, ${FIRST.amount}`,
	day(first?.accountingDate) === FIRST.date &&
		day(first?.valueDate ?? null) === FIRST.valueDate &&
		first?.amount === FIRST.amount,
	`got ${day(first?.accountingDate)} / ${day(first?.valueDate ?? null)} / ${first?.amount}`
);

// ── Balance ───────────────────────────────────────────────────────────────
const total = rows.reduce((s, r) => s + r.amount, 0);
check(
	`amounts sum to ${EXPECTED_TOTAL}`,
	Math.abs(total - EXPECTED_TOTAL) < 0.005,
	`got ${total.toFixed(2)}`
);

const direction = detectFileDirection(rows);
check('file is oldest first', direction === 'asc', `got ${direction}`);
let breaks = 0;
for (let i = 1; i < rows.length; i++) {
	const before = rows[i].runningBalance! - rows[i].amount;
	if (Math.abs(before - rows[i - 1].runningBalance!) > 0.005) breaks++;
}
check('running balance chains row by row', breaks === 0, `${breaks} break(s)`);

const opening = first ? first.runningBalance! - first.amount : NaN;
const closing = rows.at(-1)?.runningBalance ?? NaN;
check(
	`opening balance ${OPENING}`,
	Math.abs(opening - OPENING) < 0.005,
	`got ${opening.toFixed(2)}`
);
check(
	`closing balance ${CLOSING}`,
	Math.abs(closing - CLOSING) < 0.005,
	`got ${closing.toFixed(2)}`
);
check(
	'opening + period = closing',
	Math.abs(opening + total - closing) < 0.005,
	`${(opening + total).toFixed(2)} vs ${closing.toFixed(2)}`
);

// ── Twins ─────────────────────────────────────────────────────────────────
const groups = new Map<string, number>();
for (const r of rows) {
	const key = `${day(r.accountingDate)}|${r.amount}|${r.description}`;
	groups.set(key, (groups.get(key) ?? 0) + 1);
}
const twinGroups = [...groups.values()].filter((n) => n > 1).length;
check(
	`identical same-day twins all kept (${EXPECTED_TWIN_GROUPS} groups)`,
	twinGroups === EXPECTED_TWIN_GROUPS,
	`got ${twinGroups}`
);

console.log('\n──────────────────────────────────────────────────────────────────────────────');
if (failures > 0) {
	console.log(` ${failures} assertion(s) FAILED ✗`);
	process.exit(1);
}
console.log(' All assertions passed ✓\n');

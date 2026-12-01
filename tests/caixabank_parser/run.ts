#!/usr/bin/env tsx
/**
 * CaixaBank ES parser test (legacy binary .xls).
 *
 * Goes through the real `uploadAndParse` entry point with no profile hint, so it also covers
 * auto-detection from the header fingerprint. Asserts that:
 *  - the file is detected as `caixabank_es` and every row parses (no skips, no errors),
 *  - every row is a posted EUR transaction with a date, a description and a running balance,
 *  - amounts survive the US thousands format (`-1,056.32`): each row's `Saldo` equals the
 *    previous (older) row's `Saldo` + its amount — a mis-parsed thousands separator breaks this,
 *  - opening + period = closing balance,
 *  - `Más datos` is folded into `notes`, minus the "Fecha de operación: …" noise.
 *
 * Prints only counts and totals (no descriptions) — the fixture is a real export.
 *
 * Run: npx tsx tests/caixabank_parser/run.ts
 */
import { readFileSync } from 'fs';
import { fixturePath } from '../fixtures.js';

const { uploadAndParse, detectFileDirection } = await import(
	'../../src/lib/server/parsers/index.js'
);

const FIXTURE = 'caixabank_eur_full-history.xls';
const EXPECTED_ROWS = 802; // pinned to the fixture — update if it is replaced

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
	if (!ok) failures++;
	console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
}

const buffer = readFileSync(fixturePath(FIXTURE));
const file = new File([buffer], FIXTURE, { type: 'application/vnd.ms-excel' });
const { profileId, result } = await uploadAndParse(file, null);
const { rows, skippedCount, errors } = result;

console.log('\n══════════════════════════════════════════════════════════════════════════════');
console.log(` ${FIXTURE} — CaixaBank parser`);
console.log('══════════════════════════════════════════════════════════════════════════════');

// ── Detection & completeness ──────────────────────────────────────────────
check('auto-detected as caixabank_es', profileId === 'caixabank_es', `got ${profileId}`);
check(`parses all ${EXPECTED_ROWS} rows`, rows.length === EXPECTED_ROWS, `got ${rows.length}`);
check('no skipped rows', skippedCount === 0, `skipped ${skippedCount}`);
check('no parse errors', errors.length === 0, errors.slice(0, 3).join(' | '));

// ── Per-row shape ─────────────────────────────────────────────────────────
const bad = (pred: (r: (typeof rows)[number]) => boolean) => rows.filter((r) => !pred(r)).length;
check('every accounting date is valid', bad((r) => !isNaN(r.accountingDate.getTime())) === 0);
check('every value date is valid', bad((r) => !!r.valueDate && !isNaN(r.valueDate.getTime())) === 0);
check('every amount is a finite non-zero number', bad((r) => Number.isFinite(r.amount) && r.amount !== 0) === 0);
check('every row has a description', bad((r) => r.description.trim().length > 0) === 0);
check('every row is EUR', bad((r) => r.currency === 'EUR') === 0);
check('every row is posted', bad((r) => r.status === 'posted') === 0);
check('every row has a running balance', bad((r) => r.runningBalance !== null) === 0);
check('no fees split out (baked into amounts)', bad((r) => r.fee === 0) === 0);

// ── Thousands format + balance chain ─────────────────────────────────────
const direction = detectFileDirection(rows);
check('file is newest-first', direction === 'desc', `got ${direction}`);

const chronological = direction === 'desc' ? [...rows].reverse() : rows;
const big = rows.filter((r) => Math.abs(r.amount) >= 1000).length;
check('fixture exercises 4-digit amounts', big > 0, `${big} rows with |amount| ≥ 1,000`);

let chainBreaks = 0;
for (let i = 1; i < chronological.length; i++) {
	const prev = chronological[i - 1].runningBalance!;
	const cur = chronological[i];
	if (Math.abs(prev + cur.amount - cur.runningBalance!) >= 0.005) chainBreaks++;
}
check(
	'Saldo chain holds row by row (previous + amount = Saldo)',
	chainBreaks === 0,
	`${chainBreaks} break(s)`
);

const first = chronological[0];
const last = chronological[chronological.length - 1];
const opening = first.runningBalance! - first.amount;
const period = rows.reduce((s, r) => s + r.amount, 0);
const closing = last.runningBalance!;
check(
	'opening + period = closing',
	Math.abs(opening + period - closing) < 0.01,
	`${opening.toFixed(2)} + ${period.toFixed(2)} vs ${closing.toFixed(2)}`
);

// ── Más datos → notes ────────────────────────────────────────────────────
const withNotes = rows.filter((r) => r.notes).length;
check('Más datos folded into notes for some rows', withNotes > 0, `${withNotes} rows with notes`);
check(
	'"Fecha de operación" noise never lands in notes',
	rows.filter((r) => r.notes && /^fecha de operaci(?:o|ó)n/i.test(r.notes)).length === 0
);

console.log('\n──────────────────────────────────────────────────────────────────────────────');
if (failures > 0) {
	console.log(` ${failures} assertion(s) FAILED ✗`);
	process.exit(1);
}
console.log(' All assertions passed ✓\n');

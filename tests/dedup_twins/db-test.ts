#!/usr/bin/env tsx
/**
 * Integration test: multiset dedup + balance anchoring against the TEST Postgres.
 *
 *  A. Identical same-day twins (date-only export, no time) are kept distinct:
 *     - a file listing the pair twice inserts both on first import and matches both on re-import;
 *     - when the DB has lost one copy, re-import inserts exactly that copy (not zero);
 *     - the surviving copy is never reported as a deletion candidate (no false "missing" rows).
 *  B. Same-amount, different-description rows on the same day are inserted, not renamed.
 *  C. anchorBalance sets current_balance exactly, and anchoring as-of an earlier date does not
 *     double-count rows that come after it.
 *
 * Run: npx tsx tests/dedup_twins/db-test.ts   (driven by `npm run test:all`)
 */

// ── Load TEST env only (refuses to run against preview/prod) ───────────────
import { TEST_DATABASE_URL as DATABASE_URL } from '../_shims/load-test-env.js';

import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { eq } from 'drizzle-orm';
import type { NormalizedTransaction } from '../../src/lib/server/parsers/types.js';

const { classifyUpload, classifyBatch } = await import('../../src/lib/server/dedup.js');
const { anchorBalance } = await import('../../src/lib/server/balance.js');

const client = postgres(DATABASE_URL);
const schema = await import('../../src/lib/server/db/schema.js');
const { transactions, bankAccounts, authUser } = schema;
const db = drizzle(client, { schema });

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
	console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? `  (${detail})` : ''}`);
	if (!ok) failures++;
}

const user = await db.query.authUser.findFirst({ columns: { id: true, workspaceId: true } });
if (!user?.workspaceId) {
	console.error('No seeded user found — run: npm run test:db:reset first');
	await client.end();
	process.exit(1);
}

const [account] = await db
	.insert(bankAccounts)
	.values({
		ownerUserId: user.id,
		workspaceId: user.workspaceId,
		displayName: '__DEDUP_TWINS__',
		institutionName: 'Test',
		bankProfileId: 'bankinter_es',
		ibanLast4: '0001',
		currency: 'EUR'
	})
	.returning({ id: bankAccounts.id });

function row(
	date: string,
	amount: number,
	description: string,
	extra: Partial<NormalizedTransaction> = {}
): NormalizedTransaction {
	return {
		accountingDate: new Date(date),
		valueDate: null,
		amount,
		fee: 0,
		currency: 'EUR',
		amountOriginal: amount,
		currencyOriginal: 'EUR',
		description,
		runningBalance: null,
		status: 'posted',
		rawType: null,
		isTransferCandidate: false,
		isFxCandidate: false,
		category: null,
		costGroup: null,
		city: null,
		notes: null,
		internalId: null,
		sourceIndex: 0,
		...extra
	} as NormalizedTransaction;
}

/** Persist rows the way the import loop does for `insert` actions. */
async function persist(rows: NormalizedTransaction[]) {
	if (rows.length === 0) return;
	await db.insert(transactions).values(
		rows.map((r) => ({
			bankAccountId: account.id,
			accountingDate: r.accountingDate,
			amount: r.amount.toFixed(4),
			fee: '0.0000',
			currency: r.currency,
			amountOriginal: r.amountOriginal.toFixed(4),
			currencyOriginal: r.currencyOriginal,
			description: r.description,
			status: r.status,
			payerUserId: user!.id,
			syncSource: 'csv_upload' as const
		}))
	);
}

async function clearTransactions() {
	await db.delete(transactions).where(eq(transactions.bankAccountId, account.id));
}

try {
	// ── A. identical same-day twins ────────────────────────────────────────────
	console.log('\nA. identical same-day twins');
	const TWIN = '2026-03-31T00:00:00Z';
	const twins = [row(TWIN, -760, 'TRANS INM/ ADRIAN'), row(TWIN, -760, 'TRANS INM/ ADRIAN')];

	const first = await classifyUpload(twins, account.id);
	check(
		'first import: both twins are new',
		first.summary.newCount === 2,
		`new=${first.summary.newCount}`
	);
	await persist(twins);

	const reimport = await classifyUpload(twins, account.id);
	check(
		're-import: both twins are duplicates, not one',
		reimport.summary.duplicateCount === 2 && reimport.summary.newCount === 0,
		`dup=${reimport.summary.duplicateCount} new=${reimport.summary.newCount}`
	);
	check(
		're-import: both existing rows are matched (no false deletion candidate)',
		reimport.matchedExistingIds.size === 2,
		`matched=${reimport.matchedExistingIds.size}`
	);

	// Drop one copy from the DB (as if an earlier import had collapsed it); file still has two.
	const [oneCopy] = await db
		.select({ id: transactions.id })
		.from(transactions)
		.where(eq(transactions.bankAccountId, account.id))
		.limit(1);
	await db.delete(transactions).where(eq(transactions.id, oneCopy.id));

	const missing = await classifyUpload(twins, account.id);
	check(
		'DB short one copy: exactly one new row is inserted',
		missing.summary.newCount === 1 && missing.summary.duplicateCount === 1,
		`new=${missing.summary.newCount} dup=${missing.summary.duplicateCount}`
	);
	check('DB short one copy: no review flag', missing.summary.reviewCount === 0);
	await clearTransactions();

	// ── B. same amount, different description, same day ──────────────────────
	console.log('\nB. same amount, different description, same day');
	const existingB = row('2026-06-14T17:43:00Z', -36.45, 'Iberia');
	await persist([existingB]);
	const file = [
		row('2026-06-14T17:43:00Z', -36.45, 'Iberia'), // genuinely the stored row
		row('2026-06-14T17:43:00Z', -36.45, 'Iberia Plus') // a different charge, same amount/day
	];
	const b = await classifyUpload(file, account.id);
	check(
		'distinct charge is inserted rather than renaming the stored row',
		b.summary.newCount === 1 && b.summary.duplicateCount === 1 && b.summary.updateCount === 0,
		`new=${b.summary.newCount} dup=${b.summary.duplicateCount} upd=${b.summary.updateCount}`
	);
	const bBatch = await classifyBatch(file, account.id);
	check(
		'classifyBatch returns one result per input row, in order',
		bBatch.length === 2 && bBatch[0].action === 'skip' && bBatch[1].action === 'insert'
	);
	await clearTransactions();

	// ── C. balance anchoring ──────────────────────────────────────────────────
	console.log('\nC. anchorBalance');
	await persist([
		row('2026-05-01T00:00:00Z', -100, 'a'),
		row('2026-05-10T00:00:00Z', -50, 'b'),
		row('2026-05-20T00:00:00Z', 25, 'c')
	]);
	const sumRows = -125;

	await anchorBalance(account.id, 1000, null, user.id);
	let acc = await db.query.bankAccounts.findFirst({ where: eq(bankAccounts.id, account.id) });
	check(
		'anchor "now": current_balance = 1000',
		Math.abs(Number(acc!.currentBalance) - 1000) < 0.0001,
		`current=${acc!.currentBalance}`
	);
	const opening = await db.query.transactions.findFirst({
		where: (t, { and, eq }) => and(eq(t.bankAccountId, account.id), eq(t.isOpeningBalance, true))
	});
	check(
		'anchor "now": opening = 1000 − Σ rows',
		!!opening && Math.abs(Number(opening.amount) - (1000 - sumRows)) < 0.0001,
		`opening=${opening?.amount}`
	);

	// Anchor as-of 2026-05-10 with balance 500: rows after that date (+25) still apply on top.
	await anchorBalance(account.id, 500, '2026-05-10', user.id);
	acc = await db.query.bankAccounts.findFirst({ where: eq(bankAccounts.id, account.id) });
	check(
		'anchor as-of earlier date: current = balance + later rows (500 + 25)',
		Math.abs(Number(acc!.currentBalance) - 525) < 0.0001,
		`current=${acc!.currentBalance}`
	);

	// Re-anchoring with the same reading is idempotent (no second opening row, same total).
	await anchorBalance(account.id, 500, '2026-05-10', user.id);
	const openingRows = await db.query.transactions.findMany({
		where: (t, { and, eq }) => and(eq(t.bankAccountId, account.id), eq(t.isOpeningBalance, true))
	});
	acc = await db.query.bankAccounts.findFirst({ where: eq(bankAccounts.id, account.id) });
	check(
		're-anchor is idempotent: one opening row, same total',
		openingRows.length === 1 && Math.abs(Number(acc!.currentBalance) - 525) < 0.0001,
		`openingRows=${openingRows.length} current=${acc!.currentBalance}`
	);
} finally {
	await db.delete(bankAccounts).where(eq(bankAccounts.id, account.id));
	console.log('\nCleaned up test data.');
	await client.end();
}

console.log(
	failures === 0 ? '\n✓ PASS — dedup twins + balance anchor\n' : `\n✗ FAIL — ${failures} check(s)\n`
);
process.exit(failures === 0 ? 0 : 1);

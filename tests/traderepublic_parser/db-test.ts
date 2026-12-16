#!/usr/bin/env tsx
/**
 * Integration test: Trade Republic import against the TEST Postgres.
 *
 *  A. The account seeded by `npm run test:db:reset`, which goes through the real HTTP import:
 *     every row, its bank id, tax, counterparty digits and security are stored.
 *  B. The bank's id drives dedup: the same file again is all duplicates, two look-alike payments
 *     with different ids stay apart, and a row listed twice in one file is imported once.
 *  C. Deleting a transaction deletes its security.
 *
 * Run: npx tsx tests/traderepublic_parser/db-test.ts   (driven by `npm run test:all`)
 */

// ── Load TEST env only (refuses to run against preview/prod) ───────────────
import { TEST_DATABASE_URL as DATABASE_URL } from '../_shims/load-test-env.js';

import { readFileSync } from 'fs';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { eq, inArray } from 'drizzle-orm';
import { fixturePath } from '../fixtures.js';
import type { NormalizedTransaction } from '../../src/lib/server/parsers/types.js';

const { classifyUpload } = await import('../../src/lib/server/dedup.js');
const { uploadAndParse } = await import('../../src/lib/server/parsers/index.js');

const client = postgres(DATABASE_URL);
const schema = await import('../../src/lib/server/db/schema.js');
const { transactions, transactionSecurities, bankAccounts, categories } = schema;
const db = drizzle(client, { schema });

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
	console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? `  (${detail})` : ''}`);
	if (!ok) failures++;
}

const FIXTURE = 'traderepublic_eur_full-history.csv';
const seeded = await db.query.bankAccounts.findFirst({
	where: eq(bankAccounts.bankProfileId, 'traderepublic')
});
if (!seeded) {
	console.error('No seeded Trade Republic account — run: npm run test:db:reset first');
	await client.end();
	process.exit(1);
}
const file = new File([readFileSync(fixturePath(FIXTURE))], FIXTURE, { type: 'text/csv' });
const { rows: parsed } = (await uploadAndParse(file, 'traderepublic')).result;

let tempAccountId: string | null = null;
try {
	console.log('\nA. stored by the real import');
	const stored = await db.query.transactions.findMany({
		where: eq(transactions.bankAccountId, seeded.id),
		with: { security: true }
	});
	const bankRows = stored.filter((t) => !t.isOpeningBalance);
	const total = (f: (t: (typeof bankRows)[number]) => string) =>
		bankRows.reduce((s, t) => s + Number(f(t)), 0).toFixed(2);
	check('every row stored', bankRows.length === parsed.length, `${bankRows.length}`);
	check(
		'net amounts',
		total((t) => t.amount) === '4542.44',
		total((t) => t.amount)
	);
	check(
		'tax',
		total((t) => t.tax) === '5.58',
		total((t) => t.tax)
	);
	check(
		'bank ids',
		bankRows.every((t) => t.externalId)
	);
	check(
		'counterparty digits and name on the 6 transfers',
		bankRows.filter((t) => t.counterpartyIbanLast4 && t.debtorName).length === 6
	);
	const withSecurity = bankRows.filter((t) => t.security);
	check(
		'14 securities, each on its own row',
		withSecurity.length === 14 &&
			withSecurity.every((t) => t.description.endsWith(t.security!.name))
	);
	const junk = await db.query.categories.findMany({
		where: inArray(categories.name, ['CASH', 'TRADING'])
	});
	check('no CASH/TRADING categories created', junk.length === 0);

	console.log('\nB. dedup by bank id');
	const again = await classifyUpload(parsed, seeded.id);
	check(
		'same file again: all duplicates',
		again.summary.duplicateCount === parsed.length && again.summary.newCount === 0,
		JSON.stringify(again.summary)
	);

	const [temp] = await db
		.insert(bankAccounts)
		.values({
			ownerUserId: seeded.ownerUserId,
			workspaceId: seeded.workspaceId,
			displayName: '__TR_DEDUP__',
			institutionName: 'Test',
			bankProfileId: 'bankinter_es',
			currency: 'EUR'
		})
		.returning({ id: bankAccounts.id });
	tempAccountId = temp.id;
	const day = new Date('2026-09-24T00:00:00Z');
	const [existing] = await db
		.insert(transactions)
		.values({
			bankAccountId: temp.id,
			accountingDate: day,
			amount: '1000.0000',
			currency: 'EUR',
			description: 'Transfer from LAURA GOMEZ (··1234)',
			externalId: 'bank-1',
			payerUserId: seeded.ownerUserId
		})
		.returning({ id: transactions.id });
	const row = (externalId: string | null, description = 'Transfer from LAURA GOMEZ (··1234)') =>
		({
			...parsed[0],
			accountingDate: day,
			amount: 1000,
			description,
			externalId
		}) as NormalizedTransaction;
	const actions = async (...rows: NormalizedTransaction[]) =>
		(await classifyUpload(rows, temp.id)).results.map((r) => r.action).join();

	check('same id, new wording: duplicate', (await actions(row('bank-1', 'Reworded'))) === 'skip');
	check('same text, other id: new', (await actions(row('bank-2'))) === 'insert');
	check(
		'other text, other id: new, not renamed',
		(await actions(row('bank-2', 'Other'))) === 'insert'
	);
	check('no id (a Clair export): still matched by text', (await actions(row(null))) === 'skip');
	check(
		'listed twice in one file: imported once',
		(await actions(row('bank-3'), row('bank-3'))) === 'insert,skip'
	);

	console.log('\nC. cascade');
	await db.insert(transactionSecurities).values({
		transactionId: existing.id,
		eventType: 'buy',
		name: 'Acme',
		shares: '0.2607760000',
		price: '31.0200000000'
	});
	await db.delete(transactions).where(eq(transactions.id, existing.id));
	const left = await db.query.transactionSecurities.findFirst({
		where: eq(transactionSecurities.transactionId, existing.id)
	});
	check('security goes with its transaction', left === undefined);
} finally {
	if (tempAccountId) {
		await db.delete(transactions).where(eq(transactions.bankAccountId, tempAccountId));
		await db.delete(bankAccounts).where(eq(bankAccounts.id, tempAccountId));
	}
	await client.end();
}

console.log('');
if (failures > 0) {
	console.log(` ${failures} assertion(s) FAILED ✗`);
	process.exit(1);
}
console.log(' All assertions passed ✓\n');
process.exit(0);

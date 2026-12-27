#!/usr/bin/env tsx
/**
 * Integration test: bank sync rows through the shared import core, against the TEST Postgres.
 *
 *  A. A file import (Bankinter-style wording), then the same days from the API (other wording,
 *     one row booked a day later, entry_reference set): nothing is duplicated, the file rows
 *     receive the provider ref and the counterparty, and genuinely new rows are inserted.
 *  B. The same sync again: everything is a duplicate (matched by provider ref).
 *  C. A pending row that settles with an entry_reference: status update, ref attached.
 *  D. Two file rows the API row could be (same amount, both within the tolerance, neither on
 *     the same day) → review.
 *  E. The bank's balance anchors the ledger.
 *
 * Run: npx tsx tests/bank_sync/db-test.ts   (driven by `npm run test:all`)
 */

// ── Load TEST env only (refuses to run against preview/prod) ───────────────
import { TEST_DATABASE_URL as DATABASE_URL } from '../_shims/load-test-env.js';
// No AI calls from this harness (.env.test.local may hold a real key): tagging skips without one.
process.env.ANTHROPIC_API_KEY = '';

import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { and, eq } from 'drizzle-orm';
import type { NormalizedTransaction } from '../../src/lib/server/parsers/types.js';
import type { EbTransaction } from '../../src/lib/server/bank-sync/types.js';

const { ingestRows } = await import('../../src/lib/server/import/ingest.js');
const { normalizeAll } = await import('../../src/lib/server/bank-sync/normalize.js');
const { API_HINTS } = await import('../../src/lib/server/bank-sync/hints.js');
const { preCategorize } = await import('../../src/lib/server/parsers/pre-categorize.js');

const client = postgres(DATABASE_URL);
const schema = await import('../../src/lib/server/db/schema.js');
const { transactions, bankAccounts } = schema;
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
		displayName: '__BANK_SYNC__',
		institutionName: 'Bankinter',
		bankProfileId: 'bankinter_es',
		ibanLast4: '0002',
		currency: 'EUR'
	})
	.returning();

/** A row as the Bankinter file parser produces it (date-only, posted). */
function fileRow(day: string, amount: number, description: string): NormalizedTransaction {
	return preCategorize({
		accountingDate: new Date(`${day}T00:00:00Z`),
		valueDate: new Date(`${day}T00:00:00Z`),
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
		sourceIndex: 0
	});
}

const api = (t: Partial<EbTransaction>): EbTransaction => ({
	transaction_amount: { currency: 'EUR', amount: '1' },
	credit_debit_indicator: 'DBIT',
	status: 'BOOK',
	...t
});

const base = {
	account,
	userId: user.id,
	accessibleIds: [account.id],
	bankProfileId: 'bankinter_es'
};
const sync = (
	txs: EbTransaction[],
	balance: { amount: number; asOf: string | null } | null = null
) =>
	ingestRows({
		...base,
		rows: normalizeAll(txs, API_HINTS.bankinter_es),
		source: 'bank_sync',
		label: 'Bank sync test',
		balance
	});

const rowsOf = () =>
	db
		.select()
		.from(transactions)
		.where(
			and(eq(transactions.bankAccountId, account.id), eq(transactions.isOpeningBalance, false))
		);

try {
	// ── A. file first, then the API ───────────────────────────────────────────
	console.log('\nA. file import, then the same days from the bank');
	const file = await ingestRows({
		...base,
		rows: [
			fileRow('2026-12-01', -54.3, 'RECIBO /IBERDROLA CLIENTES'),
			fileRow('2026-12-02', -23.45, 'COMPRA TARJ. 5540XXXXXXXX1234 MERCADONA'),
			fileRow('2026-12-03', 2500, 'TRANSF NOMIN /ACME SA')
		],
		source: 'file',
		label: 'bankinter.xlsx'
	});
	check('file: 3 imported', file.imported === 3, `got ${file.imported}`);

	const firstSync = [
		api({
			entry_reference: 'E1',
			transaction_amount: { currency: 'EUR', amount: '54.30' },
			booking_date: '2026-12-01',
			value_date: '2026-12-01',
			remittance_information: ['Recibo Iberdrola Clientes Sau'],
			creditor: { name: 'IBERDROLA CLIENTES SAU' },
			creditor_account: { iban: 'ES0000000000000000004321' }
		}),
		// Booked a day later by the API than in the file.
		api({
			entry_reference: 'E2',
			transaction_amount: { currency: 'EUR', amount: '23.45' },
			booking_date: '2026-12-03',
			value_date: '2026-12-02',
			remittance_information: ['MERCADONA S.A.']
		}),
		api({
			entry_reference: 'E3',
			credit_debit_indicator: 'CRDT',
			transaction_amount: { currency: 'EUR', amount: '2500' },
			booking_date: '2026-12-03',
			remittance_information: ['NOMINA DICIEMBRE'],
			debtor: { name: 'ACME SA' }
		}),
		api({
			entry_reference: 'E4',
			transaction_amount: { currency: 'EUR', amount: '9.99' },
			booking_date: '2026-12-04',
			remittance_information: ['NETFLIX.COM']
		}),
		api({
			status: 'PDNG',
			transaction_amount: { currency: 'EUR', amount: '15' },
			transaction_date: '2026-12-05',
			remittance_information: ['COMPRA TARJ. CAFE CENTRAL']
		}),
		api({
			status: 'CNCL',
			entry_reference: 'E-X',
			booking_date: '2026-12-04',
			remittance_information: ['ANULADA']
		})
	];
	const s1 = await sync(firstSync);
	check('sync: 3 file rows recognised as duplicates', s1.duplicates === 3, `got ${s1.duplicates}`);
	check('sync: 2 new rows (one booked, one pending)', s1.imported === 2, `got ${s1.imported}`);
	check('sync: nothing flagged', s1.flagged === 0, `got ${s1.flagged}`);

	const after = await rowsOf();
	check(
		'5 rows in total, the cancelled one never imported',
		after.length === 5,
		`got ${after.length}`
	);
	const iberdrola = after.find((r) => r.description === 'RECIBO /IBERDROLA CLIENTES');
	check('file row keeps its own wording and gets the ref', iberdrola?.providerRef === 'E1');
	check(
		'file row gains the counterparty',
		iberdrola?.creditorName === 'IBERDROLA CLIENTES SAU' &&
			iberdrola?.counterpartyIbanLast4 === '4321'
	);
	const mercadona = after.find((r) => r.description.includes('MERCADONA'));
	check('a day apart still matched (ref attached)', mercadona?.providerRef === 'E2');
	const netflix = after.find((r) => r.providerRef === 'E4');
	check(
		'new row inserted from the sync',
		netflix?.syncSource === 'bank_sync' && netflix.description === 'NETFLIX.COM'
	);

	// ── B. the same sync again ─────────────────────────────────────────────────
	console.log('\nB. the same sync again');
	const s2 = await sync(firstSync);
	check(
		'nothing new',
		s2.imported === 0 && s2.flagged === 0,
		`imported ${s2.imported}, flagged ${s2.flagged}`
	);
	check('all 5 duplicates', s2.duplicates === 5, `got ${s2.duplicates}`);

	// ── C. the pending row settles ─────────────────────────────────────────────
	console.log('\nC. a pending row settles');
	const s3 = await sync([
		api({
			entry_reference: 'E5',
			transaction_amount: { currency: 'EUR', amount: '15' },
			booking_date: '2026-12-05',
			remittance_information: ['COMPRA TARJ. CAFE CENTRAL']
		})
	]);
	check(
		'one status update, no insert',
		s3.statusUpdates === 1 && s3.imported === 0,
		JSON.stringify({ u: s3.statusUpdates, i: s3.imported })
	);
	const cafe = (await rowsOf()).find((r) => r.description === 'COMPRA TARJ. CAFE CENTRAL');
	check('now posted, with its ref', cafe?.status === 'posted' && cafe.providerRef === 'E5');

	// ── D. ambiguous cross-source match ────────────────────────────────────────
	console.log('\nD. two possible file rows → review');
	await ingestRows({
		...base,
		rows: [
			fileRow('2026-12-10', -20, 'BIZUM ENVIADO /LAURA'),
			fileRow('2026-12-11', -20, 'BIZUM ENVIADO /PABLO')
		],
		source: 'file',
		label: 'bankinter-2.xlsx'
	});
	const s4 = await sync([
		api({
			entry_reference: 'E6',
			transaction_amount: { currency: 'EUR', amount: '20' },
			booking_date: '2026-12-12',
			remittance_information: ['Bizum a Laura']
		})
	]);
	check(
		'flagged for review, not merged',
		s4.flagged === 1 && s4.duplicates === 0,
		JSON.stringify({ f: s4.flagged, d: s4.duplicates })
	);

	// ── E. balance anchoring ───────────────────────────────────────────────────
	console.log('\nE. the bank balance anchors the ledger');
	await sync([], { amount: 1234.56, asOf: null });
	const [acc] = await db.select().from(bankAccounts).where(eq(bankAccounts.id, account.id));
	check(
		'current balance = the bank balance',
		Number(acc.currentBalance) === 1234.56,
		acc.currentBalance
	);
} finally {
	await db.delete(bankAccounts).where(eq(bankAccounts.id, account.id));
	await client.end();
}

console.log(failures === 0 ? '\n✓ all bank sync DB checks passed' : `\n✗ ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);

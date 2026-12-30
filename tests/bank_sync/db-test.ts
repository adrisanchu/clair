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
 *  F. Preview (dry run, Enable Banking mocked): rows classified like a sync, card statements
 *     flagged, merchant types named — and nothing written.
 *  G. History (Enable Banking mocked): the first sync asks for everything (longest, no
 *     date_from); later syncs ask since the last one; a history fetch outside the hour after the
 *     bank login is refused, inside it asks for everything and records how far back it went.
 *  H. Bankinter's "/TXT/D|" marker: same-day, same-amount twins still pair with their file rows
 *     (not review); a synced row stored with the marker gets its description refreshed, a file
 *     row never; a synced match never overwrites a user's notes.
 *  I. Review rows an older sync left (the marker made twins ambiguous): the next fetch matches
 *     each row to its file twin and removes the review row; a touched or still-ambiguous review
 *     row stays.
 *  J. Account card badges: synced / needs attention / available / none.
 *  K. Revolut pockets share one IBAN: the picker's suggestion goes by currency first. Revolut's
 *     history window is minutes, not an hour.
 *
 * Run: npx tsx tests/bank_sync/db-test.ts   (driven by `npm run test:all`)
 */

// ── Load TEST env only (refuses to run against preview/prod) ───────────────
import { TEST_DATABASE_URL as DATABASE_URL } from '../_shims/load-test-env.js';
// No AI calls from this harness (.env.test.local may hold a real key): tagging skips without one.
process.env.ANTHROPIC_API_KEY = '';

import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { and, eq, inArray } from 'drizzle-orm';
import type { NormalizedTransaction } from '../../src/lib/server/parsers/types.js';
import type { EbTransaction } from '../../src/lib/server/bank-sync/types.js';

const { ingestRows } = await import('../../src/lib/server/import/ingest.js');
const { normalizeAll } = await import('../../src/lib/server/bank-sync/normalize.js');
const { API_HINTS } = await import('../../src/lib/server/bank-sync/hints.js');
const { preCategorize } = await import('../../src/lib/server/parsers/pre-categorize.js');
const { previewAccount } = await import('../../src/lib/server/bank-sync/preview.js');
const { syncAccount, getBankSyncBadges, withinHistoryWindow } =
	await import('../../src/lib/server/bank-sync/sync.js');
const { suggestPick } = await import('../../src/lib/server/bank-sync/connections.js');
const { encryptSecret } = await import('../../src/lib/server/bank-sync/crypto.js');
const { generateKeyPairSync } = await import('node:crypto');

const client = postgres(DATABASE_URL);
const schema = await import('../../src/lib/server/db/schema.js');
const {
	transactions,
	bankAccounts,
	csvUploads,
	bankSyncCredentials,
	bankConnections,
	bankAccountLinks
} = schema;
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
	// ── F. preview: a dry run ────────────────────────────────────────────────────
	console.log('\nF. preview (dry run)');
	{
		const pem = generateKeyPairSync('rsa', { modulusLength: 2048 })
			.privateKey.export({ type: 'pkcs8', format: 'pem' })
			.toString();
		await db
			.insert(bankSyncCredentials)
			.values({
				userId: user.id,
				appId: '00000000-0000-4000-8000-000000000000',
				privateKeyEnc: encryptSecret(pem)
			})
			.onConflictDoNothing();
		const [conn] = await db
			.insert(bankConnections)
			.values({
				userId: user.id,
				workspaceId: user.workspaceId!,
				aspspName: 'Bankinter',
				aspspCountry: 'ES',
				sessionId: 'sess-preview'
			})
			.returning();
		await db
			.insert(bankAccountLinks)
			.values({ bankAccountId: account.id, connectionId: conn.id, accountUid: 'uid-preview' });

		// Enable Banking, mocked: an authorized session, three rows and a booked balance.
		const realFetch = globalThis.fetch;
		const bankRows = [
			api({
				entry_reference: 'E1',
				transaction_amount: { currency: 'EUR', amount: '54.30' },
				booking_date: '2026-12-01',
				remittance_information: ['Recibo Iberdrola']
			}),
			api({
				entry_reference: 'P1',
				transaction_amount: { currency: 'EUR', amount: '812.40' },
				booking_date: '2026-12-20',
				remittance_information: ['LIQUIDACION TARJETA CREDITO 5540']
			}),
			api({
				entry_reference: 'P2',
				transaction_amount: { currency: 'EUR', amount: '31.00' },
				booking_date: '2026-12-21',
				merchant_category_code: '5812',
				remittance_information: ['RESTAURANTE CASA PEPE'],
				creditor: { name: 'CASA PEPE SL' }
			}),
			api({
				status: 'RJCT',
				transaction_amount: { currency: 'EUR', amount: '5' },
				booking_date: '2026-12-22',
				remittance_information: ['RECHAZADA']
			})
		];
		globalThis.fetch = (async (input: string | URL | Request) => {
			const path = new URL(input instanceof Request ? input.url : input).pathname;
			const body = path.startsWith('/sessions/')
				? { status: 'AUTHORIZED', accounts: ['uid-preview'] }
				: path.endsWith('/transactions')
					? { transactions: bankRows, continuation_key: null }
					: path.endsWith('/balances')
						? {
								balances: [
									{
										name: 'b',
										balance_type: 'CLBD',
										balance_amount: { currency: 'EUR', amount: '999.99' }
									}
								]
							}
						: {};
			return new Response(JSON.stringify(body), { status: 200 });
		}) as typeof fetch;

		const countRows = async () => (await rowsOf()).length;
		const countUploads = async () =>
			(await db.select().from(csvUploads).where(eq(csvUploads.bankAccountId, account.id))).length;
		const [rowsBefore, uploadsBefore] = [await countRows(), await countUploads()];
		const [accBefore] = await db.select().from(bankAccounts).where(eq(bankAccounts.id, account.id));
		try {
			const p = await previewAccount(account.id);
			const by = (desc: string) => p.rows.find((r) => r.description === desc);
			check(
				'all four rows listed, newest first',
				p.rows.length === 4 && p.rows[0].bookingDate === '2026-12-22'
			);
			check('already-synced row → in Clair', by('Recibo Iberdrola')?.outcome === 'in_clair');
			check(
				'card statement flagged',
				by('LIQUIDACION TARJETA CREDITO 5540')?.cardStatement === true
			);
			const resto = by('RESTAURANTE CASA PEPE');
			check(
				'new row with vendor and merchant type',
				resto?.outcome === 'new' &&
					resto.counterparty === 'CASA PEPE SL' &&
					resto.mccLabel === 'Restaurants'
			);
			check('rejected row shown as not imported', by('RECHAZADA')?.outcome === 'not_imported');
			check('bank balance read', p.balance?.amount === 999.99);
		} finally {
			globalThis.fetch = realFetch;
		}
		const [accAfter] = await db.select().from(bankAccounts).where(eq(bankAccounts.id, account.id));
		const [linkAfter] = await db
			.select()
			.from(bankAccountLinks)
			.where(eq(bankAccountLinks.bankAccountId, account.id));
		check('no transaction written', (await countRows()) === rowsBefore);
		check('no upload record written', (await countUploads()) === uploadsBefore);
		check('balance untouched', accAfter.currentBalance === accBefore.currentBalance);
		check(
			'sync state untouched',
			linkAfter.lastSyncedAt === null && linkAfter.syncedThrough === null
		);
		await db.delete(bankConnections).where(eq(bankConnections.id, conn.id));
		await db.delete(bankSyncCredentials).where(eq(bankSyncCredentials.userId, user.id));
	}

	// ── G. history ──────────────────────────────────────────────────────────────
	console.log('\nG. history');
	{
		const pem = generateKeyPairSync('rsa', { modulusLength: 2048 })
			.privateKey.export({ type: 'pkcs8', format: 'pem' })
			.toString();
		await db
			.insert(bankSyncCredentials)
			.values({
				userId: user.id,
				appId: '00000000-0000-4000-8000-000000000000',
				privateKeyEnc: encryptSecret(pem)
			})
			.onConflictDoNothing();
		const [hist] = await db
			.insert(bankAccounts)
			.values({
				ownerUserId: user.id,
				workspaceId: user.workspaceId!,
				displayName: '__BANK_SYNC_HISTORY__',
				institutionName: 'Bankinter',
				bankProfileId: 'bankinter_es',
				currency: 'EUR'
			})
			.returning();
		const [conn] = await db
			.insert(bankConnections)
			.values({
				userId: user.id,
				workspaceId: user.workspaceId!,
				aspspName: 'Bankinter',
				aspspCountry: 'ES',
				sessionId: 'sess-hist'
			})
			.returning();
		await db
			.insert(bankAccountLinks)
			.values({ bankAccountId: hist.id, connectionId: conn.id, accountUid: 'uid-hist' });

		// Enable Banking, mocked: remembers each transactions query.
		const queries: URLSearchParams[] = [];
		const realFetch = globalThis.fetch;
		globalThis.fetch = (async (input: string | URL | Request) => {
			const url = new URL(input instanceof Request ? input.url : input);
			let body: unknown = {};
			if (url.pathname.startsWith('/sessions/'))
				body = { status: 'AUTHORIZED', accounts: ['uid-hist'] };
			else if (url.pathname.endsWith('/transactions')) {
				queries.push(url.searchParams);
				body = {
					continuation_key: null,
					transactions: [
						api({
							entry_reference: 'H1',
							transaction_amount: { currency: 'EUR', amount: '100' },
							credit_debit_indicator: 'CRDT',
							booking_date: '2025-02-03',
							remittance_information: ['TRASPASO AHORRO']
						}),
						api({
							entry_reference: 'H2',
							transaction_amount: { currency: 'EUR', amount: '2.5' },
							booking_date: '2026-12-19',
							remittance_information: ['COMISION']
						})
					]
				};
			} else if (url.pathname.endsWith('/balances'))
				body = {
					balances: [
						{
							name: 'b',
							balance_type: 'CLBD',
							balance_amount: { currency: 'EUR', amount: '97.5' }
						}
					]
				};
			return new Response(JSON.stringify(body), { status: 200 });
		}) as typeof fetch;

		try {
			const run = (mode?: 'history') =>
				syncAccount({
					bankAccountId: hist.id,
					userId: user.id,
					accessibleIds: [hist.id],
					mode
				});

			const first = await run();
			const q1 = queries.at(-1)!;
			check(
				'first sync: everything (longest, no date_from)',
				q1.get('strategy') === 'longest' && !q1.has('date_from')
			);
			check(
				'first sync reports how far back',
				first.ok && first.mode === 'history' && first.oldest === '2025-02-03'
			);
			const [l1] = await db
				.select()
				.from(bankAccountLinks)
				.where(eq(bankAccountLinks.bankAccountId, hist.id));
			check('history start stored', l1.historyFrom?.toISOString().slice(0, 10) === '2025-02-03');

			await run();
			const q2 = queries.at(-1)!;
			check(
				'later sync: since the last one minus the overlap',
				q2.get('strategy') === 'default' && q2.get('date_from') === '2026-12-14'
			);

			// The bank login was over an hour ago: a history fetch must ask to log in again.
			await db
				.update(bankConnections)
				.set({ createdAt: new Date(Date.now() - 2 * 3600_000) })
				.where(eq(bankConnections.id, conn.id));
			const before = queries.length;
			const late = await run('history');
			check(
				'history outside the window → fresh login needed, no call',
				!late.ok && !!late.needsFreshLogin && queries.length === before
			);

			await db
				.update(bankConnections)
				.set({ createdAt: new Date() })
				.where(eq(bankConnections.id, conn.id));
			const again = await run('history');
			const q3 = queries.at(-1)!;
			check(
				'history inside the window: everything, rows deduped',
				again.ok && q3.get('strategy') === 'longest' && !q3.has('date_from') && again.imported === 0
			);

			let refused = false;
			await db
				.update(bankConnections)
				.set({ createdAt: new Date(Date.now() - 2 * 3600_000) })
				.where(eq(bankConnections.id, conn.id));
			try {
				await previewAccount(hist.id, { history: true });
			} catch (e) {
				refused = (e as { status?: number }).status === 412;
			}
			check('full-history preview outside the window → 412', refused);
		} finally {
			globalThis.fetch = realFetch;
			await db.delete(bankAccounts).where(eq(bankAccounts.id, hist.id));
			await db.delete(bankConnections).where(eq(bankConnections.id, conn.id));
			await db.delete(bankSyncCredentials).where(eq(bankSyncCredentials.userId, user.id));
		}
	}

	// ── H. remittance marker, twins, wording and notes ─────────────────────────
	console.log('\nH. remittance marker and twins');
	{
		const [acc] = await db
			.insert(bankAccounts)
			.values({
				ownerUserId: user.id,
				workspaceId: user.workspaceId!,
				displayName: '__BANK_SYNC_TWINS__',
				institutionName: 'Bankinter',
				bankProfileId: 'bankinter_es',
				currency: 'EUR'
			})
			.returning();
		const on = { ...base, account: acc, accessibleIds: [acc.id] };
		try {
			const fileTwins = [
				fileRow('2026-08-31', -900, 'TRANS INM/ ADRIAN SANCHEZ RODR'),
				fileRow('2026-08-31', -900, 'TRANS INM/ Adrian Sanchez R (C')
			];
			const noted = {
				...fileRow('2026-09-02', -12, 'RECIBO /GIMNASIO'),
				notes: 'my own note'
			};
			await ingestRows({
				...on,
				rows: [...fileTwins, noted],
				source: 'file',
				label: 'twins.xlsx'
			});

			const synced = await ingestRows({
				...on,
				rows: normalizeAll(
					[
						api({
							entry_reference: 'T1',
							transaction_amount: { currency: 'EUR', amount: '900' },
							booking_date: '2026-08-31',
							remittance_information: ['/TXT/D|TRANS INM/ ADRIAN SANCHEZ RODR']
						}),
						api({
							entry_reference: 'T2',
							transaction_amount: { currency: 'EUR', amount: '900' },
							booking_date: '2026-08-31',
							remittance_information: ['/TXT/D|TRANS INM/ Adrian Sanchez R (C']
						}),
						api({
							entry_reference: 'T3',
							transaction_amount: { currency: 'EUR', amount: '12' },
							booking_date: '2026-09-02',
							remittance_information: ['/TXT/D|RECIBO /GIMNASIO', 'Cuota septiembre']
						})
					],
					API_HINTS.bankinter_es
				),
				source: 'bank_sync',
				label: 'Bank sync test'
			});
			check(
				'marker stripped: both twins pair with their file rows',
				synced.duplicates === 3 && synced.flagged === 0 && synced.imported === 0,
				JSON.stringify({ d: synced.duplicates, f: synced.flagged, i: synced.imported })
			);
			const stored = await db
				.select()
				.from(transactions)
				.where(
					and(eq(transactions.bankAccountId, acc.id), eq(transactions.isOpeningBalance, false))
				);
			const gym = stored.find((r) => r.description === 'RECIBO /GIMNASIO');
			check("a synced match never overwrites the user's notes", gym?.notes === 'my own note');
			const t1 = stored.find((r) => r.providerRef === 'T1');
			check(
				'each twin got its own ref',
				t1?.description === 'TRANS INM/ ADRIAN SANCHEZ RODR' &&
					stored.some(
						(r) => r.providerRef === 'T2' && r.description === 'TRANS INM/ Adrian Sanchez R (C'
					)
			);

			// A row an older sync stored with the marker; and a file row holding a ref.
			await db.insert(transactions).values({
				bankAccountId: acc.id,
				accountingDate: new Date('2026-09-10T00:00:00Z'),
				amount: '-3.0000',
				currency: 'EUR',
				amountOriginal: '-3.0000',
				currencyOriginal: 'EUR',
				description: '/TXT/D|#COMISION CUSTODIA VALORES',
				providerRef: 'T4',
				status: 'posted',
				payerUserId: user.id,
				syncSource: 'bank_sync'
			});
			const again = await ingestRows({
				...on,
				rows: normalizeAll(
					[
						api({
							entry_reference: 'T4',
							transaction_amount: { currency: 'EUR', amount: '3' },
							booking_date: '2026-09-10',
							remittance_information: ['/TXT/D|#COMISION CUSTODIA VALORES']
						}),
						api({
							entry_reference: 'T3',
							transaction_amount: { currency: 'EUR', amount: '12' },
							booking_date: '2026-09-02',
							remittance_information: ['/TXT/D|Recibo gimnasio (reworded)']
						})
					],
					API_HINTS.bankinter_es
				),
				source: 'bank_sync',
				label: 'Bank sync test'
			});
			const after = await db
				.select()
				.from(transactions)
				.where(eq(transactions.bankAccountId, acc.id));
			check(
				'synced row: description refreshed without the marker',
				after.find((r) => r.providerRef === 'T4')?.description === '#COMISION CUSTODIA VALORES' &&
					again.statusUpdates === 1
			);
			check(
				"file row with a ref: keeps the file's wording",
				after.find((r) => r.providerRef === 'T3')?.description === 'RECIBO /GIMNASIO'
			);
		} finally {
			await db.delete(bankAccounts).where(eq(bankAccounts.id, acc.id));
		}
	}

	// ── I. cleaning up an older sync's review rows ─────────────────────────────
	console.log('\nI. older review rows');
	{
		const [acc] = await db
			.insert(bankAccounts)
			.values({
				ownerUserId: user.id,
				workspaceId: user.workspaceId!,
				displayName: '__BANK_SYNC_REVIEW__',
				institutionName: 'Bankinter',
				bankProfileId: 'bankinter_es',
				currency: 'EUR'
			})
			.returning();
		const on = { ...base, account: acc, accessibleIds: [acc.id] };
		try {
			// The Excel import: two same-day transfers of 1000 € with different wording.
			await ingestRows({
				...on,
				rows: [
					fileRow('2026-12-01', -1000, 'TRANS INM/ ADRIAN SANCHEZ RODR'),
					fileRow('2026-12-01', -1000, 'TRANS INM/ Adrian Sanchez Rodr'),
					fileRow('2026-12-01', -15, 'BIZUM /PEPE')
				],
				source: 'file',
				label: 'cnom.xlsx'
			});
			// What the older sync stored: both as review rows, marker included, with their refs.
			// R3 is a third review row the user has already given a category.
			const review = (ref: string, description: string, amount = '-1000.0000', extra = {}) => ({
				bankAccountId: acc.id,
				accountingDate: new Date('2026-12-01T00:00:00Z'),
				amount,
				currency: 'EUR',
				amountOriginal: amount,
				currencyOriginal: 'EUR',
				description,
				providerRef: ref,
				isTransfer: true,
				status: 'review' as const,
				payerUserId: user.id,
				syncSource: 'bank_sync' as const,
				...extra
			});
			await db.insert(transactions).values([
				review('R1', '/TXT/D|TRANS INM/ ADRIAN SANCHEZ RODR'),
				review('R2', '/TXT/D|TRANS INM/ Adrian Sanchez Rodr'),
				review('R3', '/TXT/D|BIZUM /LAURA', '-20.0000', { categoryOverride: 'Gifts' }),
				// R4 has a file twin, but the user wrote a note on it: it must not be removed.
				review('R4', '/TXT/D|BIZUM /PEPE', '-15.0000', { notes: 'ask Pepe', isTransfer: false })
			]);

			const res = await ingestRows({
				...on,
				rows: normalizeAll(
					[
						api({
							entry_reference: 'R1',
							transaction_amount: { currency: 'EUR', amount: '1000' },
							booking_date: '2026-12-01',
							remittance_information: ['/TXT/D|TRANS INM/ ADRIAN SANCHEZ RODR']
						}),
						api({
							entry_reference: 'R2',
							transaction_amount: { currency: 'EUR', amount: '1000' },
							booking_date: '2026-12-01',
							remittance_information: ['/TXT/D|TRANS INM/ Adrian Sanchez Rodr']
						}),
						api({
							entry_reference: 'R3',
							transaction_amount: { currency: 'EUR', amount: '20' },
							booking_date: '2026-12-01',
							remittance_information: ['/TXT/D|BIZUM /LAURA']
						}),
						api({
							entry_reference: 'R4',
							transaction_amount: { currency: 'EUR', amount: '15' },
							booking_date: '2026-12-01',
							remittance_information: ['/TXT/D|BIZUM /PEPE']
						})
					],
					API_HINTS.bankinter_es
				),
				source: 'bank_sync',
				label: 'Bank history test'
			});
			const rowsNow = await db
				.select()
				.from(transactions)
				.where(
					and(eq(transactions.bankAccountId, acc.id), eq(transactions.isOpeningBalance, false))
				);
			check(
				'both duplicate review rows removed',
				res.resolvedReviews === 2 &&
					!rowsNow.some((r) => r.providerRef === 'R1' && r.status === 'review') &&
					!rowsNow.some((r) => r.providerRef === 'R2' && r.status === 'review'),
				`resolved ${res.resolvedReviews}`
			);
			check(
				'the file rows now carry the refs',
				rowsNow.some(
					(r) => r.providerRef === 'R1' && r.description === 'TRANS INM/ ADRIAN SANCHEZ RODR'
				) &&
					rowsNow.some(
						(r) => r.providerRef === 'R2' && r.description === 'TRANS INM/ Adrian Sanchez Rodr'
					)
			);
			check(
				'nothing inserted, nothing flagged',
				res.imported === 0 && res.flagged === 0,
				JSON.stringify({ i: res.imported, f: res.flagged })
			);
			const r3 = rowsNow.find((r) => r.providerRef === 'R3');
			check(
				'a review row with no file twin stays (wording refreshed)',
				r3?.status === 'review' &&
					r3.description === 'BIZUM /LAURA' &&
					r3.categoryOverride === 'Gifts'
			);
			check(
				'a review row the user touched stays, even with a file twin, and keeps its ref alone',
				rowsNow.some((r) => r.status === 'review' && r.notes === 'ask Pepe') &&
					rowsNow.filter((r) => r.providerRef === 'R4').length === 1
			);
			check(
				'5 rows left: 3 file rows + 2 kept review rows',
				rowsNow.length === 5,
				String(rowsNow.length)
			);
		} finally {
			await db.delete(bankAccounts).where(eq(bankAccounts.id, acc.id));
		}
	}
	// ── J. account card badges ─────────────────────────────────────────────────
	console.log('\nJ. account card badges');
	{
		const mk = (
			displayName: string,
			bankProfileId: string | null,
			accountType: 'bank' | 'cash' = 'bank'
		) =>
			db
				.insert(bankAccounts)
				.values({
					ownerUserId: user.id,
					workspaceId: user.workspaceId!,
					displayName,
					institutionName: 'X',
					bankProfileId,
					accountType,
					currency: 'EUR'
				})
				.returning()
				.then((r) => r[0]);
		const [linked, expiring, plain, other] = [
			await mk('__B1__', 'bankinter_es'),
			await mk('__B2__', 'caixabank_es'),
			await mk('__B3__', 'bankinter_es'),
			await mk('__B4__', 'myinvestor_es')
		];
		const [c1] = await db
			.insert(bankConnections)
			.values({
				userId: user.id,
				workspaceId: user.workspaceId!,
				aspspName: 'Bankinter',
				aspspCountry: 'ES',
				sessionId: 's1',
				validUntil: new Date(Date.now() + 100 * 86_400_000)
			})
			.returning();
		const [c2] = await db
			.insert(bankConnections)
			.values({
				userId: user.id,
				workspaceId: user.workspaceId!,
				aspspName: 'CaixaBank',
				aspspCountry: 'ES',
				sessionId: 's2',
				validUntil: new Date(Date.now() + 5 * 86_400_000)
			})
			.returning();
		await db.insert(bankAccountLinks).values([
			{
				bankAccountId: linked.id,
				connectionId: c1.id,
				accountUid: 'u1',
				product: 'CUENTA NÓMINA',
				lastSyncedAt: new Date()
			},
			{ bankAccountId: expiring.id, connectionId: c2.id, accountUid: 'u2' }
		]);
		try {
			const badges = await getBankSyncBadges([linked, expiring, plain, other]);
			const b1 = badges.get(linked.id);
			check(
				'linked → synced, with the product',
				b1?.state === 'synced' && b1.product === 'CUENTA NÓMINA'
			);
			const b2 = badges.get(expiring.id);
			check(
				'consent ending within 14 days → attention',
				b2?.state === 'attention' && !b2.needsReconnect && b2.daysLeft === 4
			);
			check(
				'supported bank, not connected → available',
				badges.get(plain.id)?.state === 'available'
			);
			check('unsupported bank → none', badges.get(other.id)?.state === 'none');
		} finally {
			for (const a of [linked, expiring, plain, other])
				await db.delete(bankAccounts).where(eq(bankAccounts.id, a.id));
			await db.delete(bankConnections).where(inArray(bankConnections.id, [c1.id, c2.id]));
		}
	}
	// ── K. Revolut pockets ──────────────────────────────────────────────────────
	console.log('\nK. Revolut pockets');
	{
		const pocket = (uid: string, currency: string, amount: number) => ({
			uid,
			identificationHash: `h-${uid}`,
			name: 'ADRIAN',
			currency,
			ibanLast4: '9999',
			balance: { amount, currency, date: null },
			linkedTo: null as string | null
		});
		const pockets = [
			pocket('eur', 'EUR', 146.69),
			pocket('sek', 'SEK', 0),
			pocket('vnd', 'VND', 0)
		];
		check(
			'EUR account → the EUR pocket',
			suggestPick({ ibanLast4: '9999', currentBalance: '146.69', currency: 'EUR' }, pockets) ===
				'eur'
		);
		check(
			'SEK account → the SEK pocket (same IBAN, same balance as VND)',
			suggestPick({ ibanLast4: '9999', currentBalance: '0', currency: 'SEK' }, pockets) === 'sek'
		);
		check(
			'pocket already linked elsewhere is never suggested',
			suggestPick({ ibanLast4: '9999', currentBalance: '0', currency: 'SEK' }, [
				{ ...pockets[1], linkedTo: 'Revolut (SEK)' },
				pockets[2]
			]) === null
		);
	}
	// ── K2. history window per bank ────────────────────────────────────────────
	{
		const loginAgo = (min: number) => new Date(Date.now() - min * 60_000);
		check('Revolut: open 3 min after login', withinHistoryWindow(loginAgo(3), 'revolut_eu'));
		check('Revolut: closed 9 min after login', !withinHistoryWindow(loginAgo(9), 'revolut_eu'));
		check(
			'Bankinter: still open 30 min after login',
			withinHistoryWindow(loginAgo(30), 'bankinter_es')
		);
	}
} finally {
	await db.delete(bankAccounts).where(eq(bankAccounts.id, account.id));
	await client.end();
}

console.log(failures === 0 ? '\n✓ all bank sync DB checks passed' : `\n✗ ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);

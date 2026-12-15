#!/usr/bin/env tsx
/**
 * Integration test: detectAndLinkTransfers against the TEST Postgres.
 *
 *  A. An unflagged new row links to a flagged row imported earlier (the direction the previous
 *     detector never tried), on both legs, and the flag spreads to the new row.
 *  B. A tie is returned as open options and nothing is written; a flagged row with no counterpart
 *     comes back with no candidates.
 *  C. Rows that can't be linked are left alone: pending, other currency, conversion leg, accounts
 *     outside the caller's access.
 *  D. A stored link serves as evidence for the next import.
 *
 * Run: npx tsx tests/transfer_matcher/db-test.ts   (driven by `npm run test:all`)
 */

// ── Load TEST env only (refuses to run against preview/prod) ───────────────
import { TEST_DATABASE_URL as DATABASE_URL } from '../_shims/load-test-env.js';

import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { eq, inArray } from 'drizzle-orm';

const { detectAndLinkTransfers } = await import('../../src/lib/server/transfer-detector.js');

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
const { id: userId, workspaceId } = user;

const accountIds = (
	await db
		.insert(bankAccounts)
		.values(
			[
				['__MATCH_MAIN__', 'Bankinter (ES)'],
				['__MATCH_BROKER__', 'MyInvestor (ES)'],
				['__MATCH_HIDDEN__', 'CaixaBank (ES)']
			].map(([displayName, institutionName]) => ({
				ownerUserId: userId,
				workspaceId: workspaceId!,
				displayName,
				institutionName,
				bankProfileId: 'bankinter_es',
				ibanLast4: '0001',
				currency: 'EUR'
			}))
		)
		.returning({ id: bankAccounts.id })
).map((a) => a.id);
const [main, broker, hidden] = accountIds;
const visible = [main, broker];

async function add(
	bankAccountId: string,
	day: string,
	amount: number,
	description: string,
	extra: Partial<typeof transactions.$inferInsert> = {}
): Promise<string> {
	const [row] = await db
		.insert(transactions)
		.values({
			bankAccountId,
			accountingDate: new Date(`${day}T00:00:00Z`),
			amount: amount.toFixed(4),
			currency: 'EUR',
			description,
			payerUserId: userId,
			...extra
		})
		.returning({ id: transactions.id });
	return row.id;
}
const get = async (id: string) =>
	(await db.query.transactions.findFirst({ where: eq(transactions.id, id) }))!;

const flagged = { isTransfer: true };

try {
	console.log('\nA. one-sided flag');
	const out = await add(main, '2026-01-13', -811, 'TRANS INM/ Laura Gomez', flagged);
	const inn = await add(broker, '2026-01-13', 811, 'A INVERTIR DE BANKINTER');
	const a = await detectAndLinkTransfers([inn], visible, userId);
	const [outRow, innRow] = [await get(out), await get(inn)];
	check('reported as linked', a.length === 1 && a[0].sourceId === inn && a[0].candidateId === out);
	check(
		'both legs point at each other',
		outRow.transferCounterpartId === inn && innRow.transferCounterpartId === out
	);
	check('the unflagged leg becomes a transfer', innRow.isTransfer);
	check('link is attributed to the user', innRow.transferLinkedById === userId);

	console.log('\nB. ties and strays');
	const tie = await add(main, '2026-02-02', -822, 'TRANS /Pedro Ruiz', flagged);
	await add(broker, '2026-02-02', 822, 'Ingreso uno', flagged);
	await add(broker, '2026-02-02', 822, 'Ingreso dos', flagged);
	const stray = await add(main, '2026-02-02', -833, 'TRANS /Nadie', flagged);
	const b = await detectAndLinkTransfers([tie, stray], visible, userId);
	const tieMatch = b.find((m) => m.sourceId === tie);
	check(
		'the tie offers both options, unlinked',
		tieMatch?.candidateId === null && tieMatch.candidates.length === 2
	);
	check('nothing was written', (await get(tie)).transferCounterpartId === null);
	const strayMatch = b.find((m) => m.sourceId === stray);
	check('the stray comes back with no candidates', strayMatch?.candidates.length === 0);

	console.log('\nC. rows that cannot be linked');
	const source = await add(main, '2026-03-03', -844, 'TRANS /Laura Gomez', flagged);
	const name = { notes: 'LAURA GOMEZ', ...flagged };
	await add(broker, '2026-03-03', 844, 'Pendiente', { ...name, status: 'pending' });
	await add(broker, '2026-03-03', 844, 'Coronas', { ...name, currency: 'SEK' });
	await add(broker, '2026-03-03', 844, 'Cambio', { ...name, conversionCounterpartId: 'x' });
	await add(hidden, '2026-03-03', 844, 'Sin acceso', name);
	const c = await detectAndLinkTransfers([source], visible, userId);
	check('none is offered or linked', c.length === 1 && c[0].candidates.length === 0);

	console.log('\nD. stored links as evidence');
	const past = async (day: string, amount: number) => [
		await add(main, day, -amount, 'TRANS INM/ Ahorro mes', flagged),
		await add(broker, day, amount, 'Aportacion')
	];
	const [o1, i1] = await past('2026-04-01', 855);
	const first = await detectAndLinkTransfers([i1], visible, userId);
	check('first time: only suggested', first[0]?.candidateId === null);
	await db.update(transactions).set({ transferCounterpartId: i1 }).where(eq(transactions.id, o1));
	await db
		.update(transactions)
		.set({ transferCounterpartId: o1, isTransfer: true })
		.where(eq(transactions.id, i1));
	const [o2, i2] = await past('2026-05-01', 855);
	const second = await detectAndLinkTransfers([i2], visible, userId);
	check('after the user links one, the next is automatic', second[0]?.candidateId === o2);
} finally {
	await db.delete(transactions).where(inArray(transactions.bankAccountId, accountIds));
	await db.delete(bankAccounts).where(inArray(bankAccounts.id, accountIds));
	await client.end();
}

console.log('');
if (failures > 0) {
	console.log(` ${failures} assertion(s) FAILED ✗`);
	process.exit(1);
}
console.log(' All assertions passed ✓\n');
process.exit(0);

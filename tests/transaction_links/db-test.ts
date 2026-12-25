#!/usr/bin/env tsx
/**
 * Integration test: transaction links against the TEST Postgres.
 *
 *  A. The Wellhub case: a gym fee on a joint account, paid back by an outsider with a transfer
 *     that was flagged as an orphan transfer. Linking clears the flag and the fee nets to 0, in
 *     Household and in Me.
 *  B. 60 paid for three, 2 × 20 back → 20 (Household), 10 in Me on a 50/50 joint account.
 *  C. One 300 transfer split over a dinner (200) and a taxi (50): the 50 left still counts.
 *  D. A SEK refund nets a EUR expense at the SEK row's own rate.
 *  E. Validation: over-allocation, a linked transfer leg, a duplicate link, inflow→inflow.
 *  F. listLinks reports gross and net; deleting a link restores the gross amount.
 *
 * Needs the seeded partner (npm run test:db:reset). Creates its own accounts and removes them.
 *
 * Run: npx tsx tests/transaction_links/db-test.ts   (driven by `npm run test:all`)
 */
import { TEST_DATABASE_URL as DATABASE_URL } from '../_shims/load-test-env.js';

import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { and, eq, inArray } from 'drizzle-orm';

const { queryCategoryBreakdown, queryTransactionsForExport, queryTransactions } =
	await import('../../src/lib/server/db/queries.js');
const { createLink, deleteLink, listLinks, queryLinkCandidates } =
	await import('../../src/lib/server/transaction-links.js');

const client = postgres(DATABASE_URL);
const schema = await import('../../src/lib/server/db/schema.js');
const {
	transactions,
	bankAccounts,
	bankAccountMembers,
	categories,
	authUser,
	workspaces,
	transactionLinks
} = schema;
const db = drizzle(client, { schema });

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
	console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? `  (${detail})` : ''}`);
	if (!ok) failures++;
}
const close = (a: number | undefined, b: number) => a !== undefined && Math.abs(a - b) < 1e-6;

const me = await db.query.authUser.findFirst({ where: eq(authUser.email, 'test@test.com') });
const partner = await db.query.authUser.findFirst({
	where: eq(authUser.email, 'partner@test.com')
});
if (!me?.workspaceId || !partner) {
	console.error('Seeded test user + partner not found — run: npm run test:db:reset first');
	await client.end();
	process.exit(1);
}
const workspaceId = me.workspaceId;
const P = '__LINKS__';
const accountIds: string[] = [];
const ME = { kind: 'me' as const, userId: me.id };

async function account(name: string, currency = 'EUR') {
	const [a] = await db
		.insert(bankAccounts)
		.values({
			ownerUserId: me!.id,
			workspaceId,
			displayName: `${P}${name}`,
			institutionName: 'Test',
			bankProfileId: 'caixabank_es',
			currency,
			visibility: 'full'
		})
		.returning({ id: bankAccounts.id });
	accountIds.push(a.id);
	return a.id;
}
async function row(
	accountId: string,
	amount: number,
	description: string,
	opts: { category?: string; isTransfer?: boolean; currency?: string; amountEur?: number } = {}
) {
	const [t] = await db
		.insert(transactions)
		.values({
			bankAccountId: accountId,
			accountingDate: new Date('2026-06-10T00:00:00'),
			amount: amount.toFixed(4),
			currency: opts.currency ?? 'EUR',
			amountEur: opts.amountEur?.toFixed(4) ?? null,
			description,
			categoryOverride: opts.category ?? null,
			isTransfer: opts.isTransfer ?? false,
			status: 'posted',
			payerUserId: me!.id,
			syncSource: 'csv_upload'
		})
		.returning({ id: transactions.id });
	return t.id;
}
const net = async (ids: string[], label: string, lens?: typeof ME) =>
	(await queryCategoryBreakdown(ids, { lens })).find((r) => r.label === label)?.net ?? 0;

try {
	await db.insert(categories).values([
		{ workspaceId, name: `${P}Gym`, color: '#000000', kind: 'expense' },
		{ workspaceId, name: `${P}Dinner`, color: '#000000', kind: 'expense' },
		{ workspaceId, name: `${P}Taxi`, color: '#000000', kind: 'expense' },
		{ workspaceId, name: `${P}Shop`, color: '#000000', kind: 'expense' }
	]);
	const joint = await account('JOINT');
	await db.insert(bankAccountMembers).values([
		{ bankAccountId: joint, userId: me.id, share: null },
		{ bankAccountId: joint, userId: partner.id, share: null }
	]);
	const accessibleIds = [...accountIds];
	const link = (aId: string, bId: string, amount: number | null = null) =>
		createLink({
			aId,
			bId,
			type: 'reimburses',
			amount,
			userId: me!.id,
			accessibleIds: [...accountIds]
		});

	// ── A. Wellhub ──────────────────────────────────────────────────────────
	console.log('\n── A. gym fee paid back by an outsider ───────────────────────');
	const gym = await row(joint, -66, 'WELLHUB FRIEND', { category: `${P}Gym` });
	const payback = await row(joint, 66, 'TRANSFERENCIA FRIEND', { isTransfer: true });
	check('before: gym −66', close(await net([joint], `${P}Gym`), -66));
	await link(payback, gym);
	const pb = await db.query.transactions.findFirst({ where: eq(transactions.id, payback) });
	check('the payback is no longer a transfer', pb?.isTransfer === false);
	check('after: gym nets to 0 (Household)', close(await net([joint], `${P}Gym`), 0));
	check('after: gym nets to 0 (Me)', close(await net([joint], `${P}Gym`, ME), 0));
	const rest = await queryCategoryBreakdown([joint]);
	check(
		'the payback adds no income',
		rest.every((r) => r.label !== null || close(r.net, 0)),
		JSON.stringify(rest)
	);

	// ── B. Dinner for three ─────────────────────────────────────────────────
	console.log('\n── B. 60 for three, 2 × 20 back ──────────────────────────────');
	const dinner = await row(joint, -60, 'RESTAURANT', { category: `${P}Dinner` });
	await link(await row(joint, 20, 'BIZUM A'), dinner);
	await link(await row(joint, 20, 'BIZUM B'), dinner);
	check('Household: −20', close(await net([joint], `${P}Dinner`), -20));
	check('Me (50/50 joint): −10', close(await net([joint], `${P}Dinner`, ME), -10));

	// ── C. One transfer over two expenses ───────────────────────────────────
	console.log('\n── C. one 300 transfer over a dinner and a taxi ──────────────');
	const other = await account('OTHER');
	const big = await row(other, 300, 'TRANSFER FROM FRIEND');
	const dinner2 = await row(other, -200, 'DINNER', { category: `${P}Dinner` });
	const taxi = await row(other, -50, 'TAXI', { category: `${P}Taxi` });
	await link(big, dinner2, 200);
	await link(big, taxi, 50);
	check('dinner nets to 0', close(await net([other], `${P}Dinner`), 0));
	check('taxi nets to 0', close(await net([other], `${P}Taxi`), 0));
	check(
		'the unallocated 50 still counts',
		close(await net([other], null as unknown as string), 50)
	);

	// ── D. Cross-currency ───────────────────────────────────────────────────
	console.log('\n── D. SEK refund on a EUR expense ────────────────────────────');
	const sekAcct = await account('SEK', 'SEK');
	const shop = await row(other, -100, 'SHOP', { category: `${P}Shop` });
	const sekRefund = await row(sekAcct, 1000, 'REFUND SEK', { currency: 'SEK', amountEur: 90 });
	await createLink({
		aId: sekRefund,
		bId: shop,
		type: 'refunds',
		amount: 500,
		userId: me.id,
		accessibleIds: [...accountIds]
	});
	check('shop nets to −55 (500 SEK at 0.09)', close(await net([other, sekAcct], `${P}Shop`), -55));

	// ── E. Validation ───────────────────────────────────────────────────────
	console.log('\n── E. validation ─────────────────────────────────────────────');
	const refused = async (fn: () => Promise<unknown>) => {
		try {
			await fn();
			return false;
		} catch {
			return true;
		}
	};
	const extra = await row(other, -80, 'X');
	check('over-allocating an inflow', await refused(() => link(big, extra, 60)));
	check('duplicate link', await refused(() => link(payback, gym)));
	check(
		'two inflows',
		await refused(async () => link(await row(joint, 5, 'IN 1'), await row(joint, 6, 'IN 2')))
	);
	const legA = await row(joint, -10, 'TRANSFER OUT', { isTransfer: true });
	const legB = await row(other, 10, 'TRANSFER IN', { isTransfer: true });
	await db
		.update(transactions)
		.set({ transferCounterpartId: legB })
		.where(eq(transactions.id, legA));
	await db
		.update(transactions)
		.set({ transferCounterpartId: legA })
		.where(eq(transactions.id, legB));
	check('a linked transfer leg', await refused(() => link(legB, dinner)));
	check(
		'an account the user can’t see',
		await refused(() =>
			createLink({
				aId: payback,
				bId: dinner,
				type: 'reimburses',
				amount: null,
				userId: me!.id,
				accessibleIds: [other]
			})
		)
	);

	// ── E2. Partly used payment, empty amount ───────────────────────────────
	console.log('\n── E2. empty amount on a partly used payment ─────────────────');
	// big (300) already gave 200 + 50: an empty amount must store the 50 left, not "all of it".
	const extra2 = await row(other, -80, 'Y', { category: `${P}Taxi` });
	const leftLink = await link(big, extra2);
	check('stores the 50 left', leftLink.amount === '50.0000', String(leftLink.amount));
	const bigView = await listLinks(big, [...accountIds]);
	check(
		'the 300 transfer is fully allocated, never double counted',
		close(bigView.netEur, 0),
		String(bigView.netEur)
	);

	// ── H. Candidate search (the picker) ────────────────────────────────────
	console.log('\n── H. link candidates ────────────────────────────────────────');
	const freshSame = await row(joint, 15, 'BIZUM C');
	const freshOther = await row(other, 15, 'BIZUM D');
	const forDinner = await queryLinkCandidates(dinner, '', [...accountIds]);
	const ids = new Set(forDinner.map((c) => c.id));
	check(
		'runs and returns money coming in',
		forDinner.length > 0 && forDinner.every((c) => c.amount > 0)
	);
	check('same account included', ids.has(freshSame));
	check('other accounts included', ids.has(freshOther));
	check('settled paybacks left out (fully used)', !ids.has(payback) && !ids.has(big));
	check('linked transfer legs left out', !ids.has(legB));
	check(
		'closest in time first, days apart computed',
		forDinner.every((c) => c.daysDiff === 0)
	);
	const searched = await queryLinkCandidates(dinner, 'REFUND', [...accountIds]);
	check(
		'q narrows by description',
		searched.length === 1 && searched[0].id === sekRefund,
		JSON.stringify(searched.map((c) => c.description))
	);
	const forBizum = await queryLinkCandidates(payback, '', [...accountIds]);
	check(
		'from an inflow it lists money going out',
		forBizum.length > 0 && forBizum.every((c) => c.amount < 0)
	);

	// ── G. Payback tolerance ────────────────────────────────────────────────
	console.log('\n── G. payback tolerance (workspace setting) ──────────────────');
	const ws = await db.query.workspaces.findFirst({ where: eq(workspaces.id, workspaceId) });
	check('default tolerance is 1 €', ws?.linkToleranceEur === '1.00', String(ws?.linkToleranceEur));
	const fee = await row(joint, -66.99, 'WELLHUB FRIEND 2', { category: `${P}Gym` });
	const rounded = await row(joint, 67, 'TRANSFERENCIA FRIEND 2', { isTransfer: true });
	const capped = await link(rounded, fee);
	check(
		'67 for 66.99 is linked, capped at 66.99',
		capped.amount === '66.9900',
		String(capped.amount)
	);
	check('0.01 reported as left on the payback', close(capped.leftoverEur, 0.01));
	const feeView = await listLinks(fee, accessibleIds);
	check('the fee nets to 0', close(feeView.netEur, 0), String(feeView.netEur));
	const paybackView = await listLinks(rounded, accessibleIds);
	check('the payback keeps 0.01', close(paybackView.netEur, 0.01), String(paybackView.netEur));

	await db.delete(transactionLinks).where(eq(transactionLinks.id, capped.id));
	await db
		.update(workspaces)
		.set({ linkToleranceEur: '0.00' })
		.where(eq(workspaces.id, workspaceId));
	try {
		check('tolerance 0 refuses the extra cent', await refused(() => link(rounded, fee)));
	} finally {
		await db
			.update(workspaces)
			.set({ linkToleranceEur: '1.00' })
			.where(eq(workspaces.id, workspaceId));
	}

	// ── F. listLinks + delete ───────────────────────────────────────────────
	console.log('\n── F. list and delete ────────────────────────────────────────');
	const view = await listLinks(dinner, accessibleIds);
	check(
		'dinner has 2 received links',
		view.links.filter((l) => l.direction === 'received').length === 2
	);
	check(
		'gross −60, net −20',
		close(view.grossEur, -60) && close(view.netEur, -20),
		`${view.grossEur} → ${view.netEur}`
	);
	const page = await queryTransactions({ accessibleIds: [...accountIds], accountIds: [joint] });
	const dinnerRow = page.rows.find((t) => t.id === dinner);
	check('table: dinner carries 2 linked ids', dinnerRow?.link?.linkedIds.length === 2);
	check(
		'table: net −20, a third left to pay back',
		close(dinnerRow?.link?.netEur, -20) && close(dinnerRow?.link?.share, 40 / 60),
		JSON.stringify(dinnerRow?.link)
	);
	check(
		'table: unlinked row has no link summary',
		page.rows.find((t) => t.id === legA)?.link === null
	);
	const exported = await queryTransactionsForExport(accessibleIds, [joint]);
	check(
		'export: linked dinner carries net −20',
		close(exported.find((e) => e.id === dinner)?.netEur ?? undefined, -20)
	);
	check('export: unlinked row has no net', exported.find((e) => e.id === legA)?.netEur === null);
	await deleteLink(view.links[0].id, dinner, accessibleIds);
	check('after deleting one: −40', close(await net([joint], `${P}Dinner`), -40));
} finally {
	if (accountIds.length) {
		await db.delete(transactions).where(inArray(transactions.bankAccountId, accountIds));
		await db.delete(bankAccounts).where(inArray(bankAccounts.id, accountIds));
	}
	await db
		.delete(categories)
		.where(
			and(
				eq(categories.workspaceId, workspaceId),
				inArray(categories.name, [`${P}Gym`, `${P}Dinner`, `${P}Taxi`, `${P}Shop`])
			)
		);
	console.log('\nCleaned up test data.');
	await client.end();
}

console.log(
	failures === 0 ? '\n✓ PASS — transaction links (DB)\n' : `\n✗ FAIL — ${failures} check(s)\n`
);
process.exit(failures === 0 ? 0 : 1);

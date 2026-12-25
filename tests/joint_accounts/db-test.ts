#!/usr/bin/env tsx
/**
 * Integration test: joint accounts and the Me / Household lens against the TEST Postgres.
 *
 *  A. Equal split (1/n): a −100 expense counts −50 for each member in Me, −100 in Household.
 *  B. Custom 70/30 split.
 *  C. A per-transaction override (only the partner's) takes the row out of my Me view.
 *  D. A partner account that is visible ('full') but not joint is none of my money: absent from
 *     Me, present in Household.
 *  E. An account without member rows is 100% its owner's (older rows, direct inserts).
 *  F. The DB refuses a share above 1.
 *
 * Needs the seeded partner (npm run test:db:reset). Creates its own accounts and removes them.
 *
 * Run: npx tsx tests/joint_accounts/db-test.ts   (driven by `npm run test:all`)
 */
import { TEST_DATABASE_URL as DATABASE_URL } from '../_shims/load-test-env.js';

import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { and, eq, inArray } from 'drizzle-orm';

const { queryCategoryBreakdown } = await import('../../src/lib/server/db/queries.js');
type Lens = import('../../src/lib/server/db/queries.js').Lens;

const client = postgres(DATABASE_URL);
const schema = await import('../../src/lib/server/db/schema.js');
const { transactions, bankAccounts, bankAccountMembers, transactionShares, categories, authUser } =
	schema;
const db = drizzle(client, { schema });

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
	console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? `  (${detail})` : ''}`);
	if (!ok) failures++;
}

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
const P = '__JOINT__';
const accountIds: string[] = [];
const ME = { kind: 'me' as const, userId: me.id };
const PARTNER = { kind: 'me' as const, userId: partner.id };
const HOUSEHOLD = { kind: 'household' as const };

async function account(name: string, owner: string, visibility: 'private' | 'full' = 'private') {
	const [a] = await db
		.insert(bankAccounts)
		.values({
			ownerUserId: owner,
			workspaceId,
			displayName: `${P}${name}`,
			institutionName: 'Test',
			bankProfileId: 'caixabank_es',
			currency: 'EUR',
			visibility
		})
		.returning({ id: bankAccounts.id });
	accountIds.push(a.id);
	return a.id;
}
async function expense(accountId: string, amount: number) {
	const [t] = await db
		.insert(transactions)
		.values({
			bankAccountId: accountId,
			accountingDate: new Date('2026-06-01T00:00:00'),
			amount: amount.toFixed(4),
			currency: 'EUR',
			description: `${P}SUPERMARKET`,
			categoryOverride: `${P}Groceries`,
			status: 'posted',
			payerUserId: me!.id,
			syncSource: 'csv_upload'
		})
		.returning({ id: transactions.id });
	return t.id;
}
async function setMembers(accountId: string, members: { userId: string; share: string | null }[]) {
	await db.delete(bankAccountMembers).where(eq(bankAccountMembers.bankAccountId, accountId));
	await db
		.insert(bankAccountMembers)
		.values(members.map((m) => ({ bankAccountId: accountId, ...m })));
}
async function spent(ids: string[], lens: Lens) {
	const rows = await queryCategoryBreakdown(ids, { lens });
	return rows.find((r) => r.label === `${P}Groceries`)?.net ?? 0;
}

try {
	await db
		.insert(categories)
		.values({ workspaceId, name: `${P}Groceries`, color: '#000000', kind: 'expense' });

	// ── A. Equal split ──────────────────────────────────────────────────────
	console.log('\n── A. equal split ────────────────────────────────────────────');
	const joint = await account('JOINT', me.id, 'full');
	const txId = await expense(joint, -100);
	await setMembers(joint, [
		{ userId: me.id, share: null },
		{ userId: partner.id, share: null }
	]);
	check('Me: −50', (await spent([joint], ME)) === -50, String(await spent([joint], ME)));
	check('Partner: −50', (await spent([joint], PARTNER)) === -50);
	check('Household: −100', (await spent([joint], HOUSEHOLD)) === -100);

	// ── B. Custom split ─────────────────────────────────────────────────────
	console.log('\n── B. custom 70/30 ───────────────────────────────────────────');
	await setMembers(joint, [
		{ userId: me.id, share: '0.7000' },
		{ userId: partner.id, share: '0.3000' }
	]);
	check('Me: −70', (await spent([joint], ME)) === -70, String(await spent([joint], ME)));
	check('Partner: −30', (await spent([joint], PARTNER)) === -30);

	// ── C. Per-transaction override ─────────────────────────────────────────
	console.log('\n── C. only the partner’s ─────────────────────────────────────');
	await db
		.insert(transactionShares)
		.values({ transactionId: txId, userId: partner.id, share: '1.0000' });
	check('Me: row drops out', (await spent([joint], ME)) === 0);
	check('Partner: −100', (await spent([joint], PARTNER)) === -100);
	check('Household unchanged: −100', (await spent([joint], HOUSEHOLD)) === -100);

	// ── D. Visible, not joint ───────────────────────────────────────────────
	console.log('\n── D. partner account visible but not joint ──────────────────');
	const theirs = await account('THEIRS', partner.id, 'full');
	await expense(theirs, -40);
	await setMembers(theirs, [{ userId: partner.id, share: null }]);
	check('Me: none of my money', (await spent([theirs], ME)) === 0);
	check('Household: −40', (await spent([theirs], HOUSEHOLD)) === -40);

	// ── E. No member rows ───────────────────────────────────────────────────
	console.log('\n── E. account without member rows ────────────────────────────');
	const legacy = await account('LEGACY', me.id);
	await expense(legacy, -10);
	check('owner: 100%', (await spent([legacy], ME)) === -10);
	check('partner: 0', (await spent([legacy], PARTNER)) === 0);

	// ── F. DB guard ─────────────────────────────────────────────────────────
	console.log('\n── F. DB refuses a share above 1 ─────────────────────────────');
	let refused = false;
	try {
		await db
			.insert(bankAccountMembers)
			.values({ bankAccountId: legacy, userId: me.id, share: '1.5000' });
	} catch {
		refused = true;
	}
	check('share 1.5 refused', refused);
} finally {
	if (accountIds.length) {
		await db.delete(transactions).where(inArray(transactions.bankAccountId, accountIds));
		await db.delete(bankAccounts).where(inArray(bankAccounts.id, accountIds));
	}
	await db
		.delete(categories)
		.where(and(eq(categories.workspaceId, workspaceId), eq(categories.name, `${P}Groceries`)));
	console.log('\nCleaned up test data.');
	await client.end();
}

console.log(
	failures === 0 ? '\n✓ PASS — joint accounts (DB)\n' : `\n✗ FAIL — ${failures} check(s)\n`
);
process.exit(failures === 0 ? 0 : 1);

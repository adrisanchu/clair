#!/usr/bin/env tsx
/**
 * Integration test: category kind against the TEST Postgres.
 *
 *  A. Migration invariant: no top-level category without a kind, and the DB refuses one.
 *  B. The Transactions "Expenses" tab (list + tab count) only shows expense-kind rows:
 *     a fund purchase in an investment category (or an inheriting subcategory) is not an
 *     expense; an uncategorised or unmapped negative row still is.
 *  C. queryNetInvested: per-account purchases − sales of investment-kind rows (cost basis).
 *  D. The "Income" / "Investments" tabs list rows of that kind (either sign), leave out
 *     movements, and their tab counts match the lists.
 *
 * Creates its own categories + account in the seeded test workspace and removes them after.
 *
 * Run: npx tsx tests/category_kind/db-test.ts   (driven by `npm run test:all`)
 */

// ── Load TEST env only (refuses to run against preview/prod) ───────────────
import { TEST_DATABASE_URL as DATABASE_URL } from '../_shims/load-test-env.js';

import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';

const { queryTransactions, queryNetInvested } = await import('../../src/lib/server/db/queries.js');

const client = postgres(DATABASE_URL);
const schema = await import('../../src/lib/server/db/schema.js');
const { transactions, bankAccounts, categories } = schema;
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
const workspaceId = user.workspaceId;

// Prefixed names so nothing collides with the seeded workspace categories.
const P = '__KIND__';
const created: string[] = [];
let accountId: string | null = null;

try {
	// ── A. Migration invariant ──────────────────────────────────────────────
	console.log('\n── A. top-level categories always have a kind ─────────────');
	const [{ topNull }] = await db
		.select({ topNull: sql<number>`count(*)::int` })
		.from(categories)
		.where(and(isNull(categories.parentId), isNull(categories.kind)));
	check('no top-level category with a NULL kind', topNull === 0, `${topNull} found`);

	let rejected = false;
	try {
		await db.insert(categories).values({ workspaceId, name: `${P}NoKind`, color: '#000000' });
		created.push(`${P}NoKind`);
	} catch {
		rejected = true;
	}
	check('DB rejects a top-level category without a kind', rejected);

	// ── B. Expenses tab ─────────────────────────────────────────────────────
	console.log('\n── B. Expenses tab shows expense-kind rows only ───────────');
	const [inv] = await db
		.insert(categories)
		.values({ workspaceId, name: `${P}Investments`, color: '#000000', kind: 'investment' })
		.returning({ id: categories.id });
	created.push(`${P}Investments`);
	await db.insert(categories).values([
		{ workspaceId, name: `${P}Funds`, color: '#000000', kind: null, parentId: inv.id },
		{ workspaceId, name: `${P}Groceries`, color: '#000000', kind: 'expense' },
		{ workspaceId, name: `${P}Salary`, color: '#000000', kind: 'income' }
	]);
	created.push(`${P}Funds`, `${P}Groceries`, `${P}Salary`);

	const [account] = await db
		.insert(bankAccounts)
		.values({
			ownerUserId: user.id,
			workspaceId,
			displayName: `${P}ACCOUNT`,
			institutionName: 'Test',
			bankProfileId: 'myinvestor_es',
			ibanLast4: '0002',
			currency: 'EUR'
		})
		.returning({ id: bankAccounts.id });
	accountId = account.id;

	const tx = (
		description: string,
		amount: number,
		cats: { override?: string; ai?: string; isTransfer?: boolean } = {}
	) => ({
		bankAccountId: account.id,
		accountingDate: new Date('2026-06-01'),
		amount: amount.toFixed(4),
		fee: '0.0000',
		currency: 'EUR',
		amountOriginal: amount.toFixed(4),
		currencyOriginal: 'EUR',
		description,
		status: 'posted' as const,
		payerUserId: user.id,
		syncSource: 'csv_upload' as const,
		categoryOverride: cats.override ?? null,
		categoryAI: cats.ai ?? null,
		isTransfer: cats.isTransfer ?? false
	});
	await db.insert(transactions).values([
		tx('FUND BUY (parent investment)', -1000, { override: `${P}Investments` }),
		tx('FUND BUY (inheriting sub)', -500, { ai: `${P}Funds` }),
		tx('SUPERMARKET', -42.5, { override: `${P}Groceries` }),
		tx('NO CATEGORY', -7),
		tx('UNMAPPED LABEL', -3, { ai: `${P}NotARealCategory` }),
		tx('DIVIDEND', 8.9, { override: `${P}Investments` }),
		tx('PAYSLIP', 2000, { override: `${P}Salary` }),
		tx('SALARY REVERSAL', -50, { override: `${P}Salary` }),
		tx('FLAGGED TRANSFER', 300, { override: `${P}Salary`, isTransfer: true })
	]);

	const result = await queryTransactions({
		accessibleIds: [account.id],
		filter: 'expenses'
	});
	const descs = result.rows.map((r) => r.description).sort();
	check(
		'Expenses list = expense-kind, uncategorised and unmapped negatives',
		JSON.stringify(descs) === JSON.stringify(['NO CATEGORY', 'SUPERMARKET', 'UNMAPPED LABEL']),
		descs.join(', ')
	);
	check('Expenses tab count matches the list', result.counts.expenses === 3, `count=${result.counts.expenses}`);
	check('"All" still lists every row', result.counts.all === 9, `all=${result.counts.all}`);

	// ── C. Net invested per account ─────────────────────────────────────────
	console.log('\n── C. net invested per account ──────────────────────────────');
	const netInvested = await queryNetInvested([account.id]);
	// −(−1000 − 500 + 8.9): the +8.9 sits on the investment parent, so it counts as a sale.
	const ni = netInvested.get(account.id);
	check(
		'net invested = purchases − sales of investment-kind rows',
		ni !== undefined && Math.abs(ni - 1491.1) < 1e-6,
		String(ni)
	);
	check(
		'accounts with no investment rows are absent',
		(await queryNetInvested(['00000000-0000-0000-0000-000000000000'])).size === 0
	);

	// ── D. Income / Investments tabs ────────────────────────────────────────
	console.log('\n── D. Income and Investments tabs ───────────────────────────');
	const income = await queryTransactions({ accessibleIds: [account.id], filter: 'income' });
	const incomeDescs = income.rows.map((r) => r.description).sort();
	check(
		'Income lists income-kind rows of either sign, not transfers',
		JSON.stringify(incomeDescs) === JSON.stringify(['PAYSLIP', 'SALARY REVERSAL']),
		incomeDescs.join(', ')
	);
	check('Income tab count matches the list', income.counts.income === 2, `count=${income.counts.income}`);
	check('Income total drives pagination', income.total === 2, `total=${income.total}`);

	const investments = await queryTransactions({ accessibleIds: [account.id], filter: 'investments' });
	const invDescs = investments.rows.map((r) => r.description).sort();
	check(
		'Investments lists purchases and sales (parent and inheriting subcategory)',
		JSON.stringify(invDescs) ===
			JSON.stringify(['DIVIDEND', 'FUND BUY (inheriting sub)', 'FUND BUY (parent investment)']),
		invDescs.join(', ')
	);
	check(
		'Investments tab count matches the list',
		investments.counts.investments === 3,
		`count=${investments.counts.investments}`
	);
} finally {
	if (accountId) {
		await db.delete(transactions).where(eq(transactions.bankAccountId, accountId));
		await db.delete(bankAccounts).where(eq(bankAccounts.id, accountId));
	}
	// Children first (the parent row is referenced by parent_id).
	if (created.length) {
		await db
			.delete(categories)
			.where(and(eq(categories.workspaceId, workspaceId), inArray(categories.name, created), sql`${categories.parentId} IS NOT NULL`));
		await db
			.delete(categories)
			.where(and(eq(categories.workspaceId, workspaceId), inArray(categories.name, created)));
	}
	console.log('\nCleaned up test data.');
	await client.end();
}

console.log(failures === 0 ? '\n✓ PASS — category kind (DB)\n' : `\n✗ FAIL — ${failures} check(s)\n`);
process.exit(failures === 0 ? 0 : 1);

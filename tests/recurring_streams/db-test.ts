#!/usr/bin/env tsx
/**
 * Integration test: recurring inflow streams (#91) against the TEST Postgres.
 *
 *  A. A monthly payslip stored as orphan transfers (the old preCategorize bug) is suggested as an
 *     `income` stream; irregular inflows are not.
 *  B. Confirming it as income clears the transfer flag and files the rows under the chosen
 *     income category, so they count in queryCategoryBreakdown. A category set by the user is kept.
 *  C. Refreshing again never touches the decided stream.
 *  D. A new payslip imported later picks up the decision (applyConfirmedStreams).
 *  E. A stream confirmed as a transfer keeps its rows out of reports.
 *
 * Creates its own account + category in the seeded test workspace and removes them after.
 *
 * Run: npx tsx tests/recurring_streams/db-test.ts   (driven by `npm run test:all`)
 */
import { TEST_DATABASE_URL as DATABASE_URL } from '../_shims/load-test-env.js';

import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { and, eq, inArray } from 'drizzle-orm';

const { refreshStreamSuggestions, decideStream, applyConfirmedStreams } =
	await import('../../src/lib/server/recurring-stream-detector.js');
const { queryCategoryBreakdown } = await import('../../src/lib/server/db/queries.js');

const client = postgres(DATABASE_URL);
const schema = await import('../../src/lib/server/db/schema.js');
const { transactions, bankAccounts, categories, recurringStreams } = schema;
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
const P = '__STREAM__';
let accountId: string | null = null;

try {
	await db
		.insert(categories)
		.values({ workspaceId, name: `${P}Salary`, color: '#000000', kind: 'income' });
	const [account] = await db
		.insert(bankAccounts)
		.values({
			ownerUserId: user.id,
			workspaceId,
			displayName: `${P}ACCOUNT`,
			institutionName: 'Test',
			bankProfileId: 'bankinter_es',
			currency: 'EUR'
		})
		.returning({ id: bankAccounts.id });
	accountId = account.id;

	const row = (date: string, amount: number, description: string, isTransfer = true) => ({
		bankAccountId: account.id,
		accountingDate: new Date(`${date}T00:00:00`),
		amount: amount.toFixed(4),
		currency: 'EUR',
		amountOriginal: amount.toFixed(4),
		currencyOriginal: 'EUR',
		description,
		isTransfer,
		status: 'posted' as const,
		payerUserId: user.id,
		syncSource: 'csv_upload' as const
	});
	const inserted = await db
		.insert(transactions)
		.values([
			...['01-26', '02-26', '03-25', '04-27', '05-26'].map((d) =>
				row(`2026-${d}`, 3000, `TRANSF NOMIN /${P}EMPLOYER`)
			),
			row('2026-02-10', 120, 'PAGO BIZUM DE JOHN', false),
			row('2026-05-02', 45, 'PAGO BIZUM DE JOHN', false),
			...['01-01', '02-01', '03-01', '04-01'].map((d) => row(`2026-${d}`, 500, `${P} PARTNER`))
		])
		.returning({ id: transactions.id, description: transactions.description });
	const payslipIds = inserted.filter((r) => r.description.includes('NOMIN')).map((r) => r.id);
	// The user had already filed one payslip themselves: that choice must survive.
	await db
		.update(transactions)
		.set({ categoryOverride: `${P}Salary`, isTransfer: false })
		.where(eq(transactions.id, payslipIds[0]));

	// ── A. Suggestion ───────────────────────────────────────────────────────
	console.log('\n── A. detection ──────────────────────────────────────────────');
	await refreshStreamSuggestions(workspaceId);
	const streams = await db
		.select()
		.from(recurringStreams)
		.where(eq(recurringStreams.bankAccountId, account.id));
	const payslip = streams.find((s) => s.label.includes('NOMIN'));
	check('payslip stream suggested', payslip?.status === 'suggested');
	check('suggested as income', payslip?.kind === 'income');
	check(
		'4 unfiled payslips in it (the filed one is already income)',
		payslip?.occurrences === 4,
		`${payslip?.occurrences}`
	);
	check('Bizums are not a stream', !streams.some((s) => s.label.includes('BIZUM')));
	const partner = streams.find((s) => s.label.includes('PARTNER'));
	check('partner contributions are a stream', partner !== undefined);

	const before = await queryCategoryBreakdown([account.id]);
	check(
		'before: only the filed payslip counts as income',
		before.find((b) => b.label === `${P}Salary`)?.net === 3000,
		JSON.stringify(before)
	);

	// ── B. Confirm as income ────────────────────────────────────────────────
	console.log('\n── B. confirm as income ──────────────────────────────────────');
	const { applied } = await decideStream(
		payslip!.id,
		{ decision: 'income', categoryLabel: `${P}Salary` },
		user.id
	);
	check('applied to all 5 payslips', applied === 5, `${applied}`);
	const rows = await db
		.select({ isTransfer: transactions.isTransfer, cat: transactions.categoryOverride })
		.from(transactions)
		.where(inArray(transactions.id, payslipIds));
	check(
		'no payslip is a transfer any more',
		rows.every((r) => !r.isTransfer)
	);
	check(
		'every payslip filed as salary',
		rows.every((r) => r.cat === `${P}Salary`)
	);
	const after = await queryCategoryBreakdown([account.id]);
	check(
		'income now counts all 5 payslips',
		after.find((b) => b.label === `${P}Salary`)?.net === 15000,
		JSON.stringify(after)
	);

	// ── C. Refresh leaves decisions alone ───────────────────────────────────
	console.log('\n── C. refresh keeps decisions ────────────────────────────────');
	await refreshStreamSuggestions(workspaceId);
	const kept = await db.query.recurringStreams.findFirst({
		where: eq(recurringStreams.id, payslip!.id)
	});
	check('stream still confirmed as income', kept?.status === 'confirmed' && kept.kind === 'income');

	// ── D. A later import applies the decision ──────────────────────────────
	console.log('\n── D. new payslip applies the decision ───────────────────────');
	const [june] = await db
		.insert(transactions)
		.values(row('2026-06-25', 3050, `TRANSF NOMIN /${P}EMPLOYER`))
		.returning({ id: transactions.id });
	const changed = await applyConfirmedStreams(account.id, [june.id], user.id);
	const juneRow = await db.query.transactions.findFirst({ where: eq(transactions.id, june.id) });
	check('one row changed', changed === 1, `${changed}`);
	check(
		'June payslip is income',
		juneRow?.isTransfer === false && juneRow.categoryOverride === `${P}Salary`
	);

	// ── E. Confirm as transfer ──────────────────────────────────────────────
	console.log('\n── E. confirm as transfer ────────────────────────────────────');
	await decideStream(partner!.id, { decision: 'transfer' }, user.id);
	const final = await queryCategoryBreakdown([account.id]);
	check(
		'partner contributions stay out of reports',
		final.every((b) => b.label !== null || Math.abs(b.net - 165) < 1e-6),
		JSON.stringify(final)
	);
} finally {
	if (accountId) {
		await db.delete(transactions).where(eq(transactions.bankAccountId, accountId));
		await db.delete(bankAccounts).where(eq(bankAccounts.id, accountId));
	}
	await db
		.delete(categories)
		.where(and(eq(categories.workspaceId, workspaceId), eq(categories.name, `${P}Salary`)));
	console.log('\nCleaned up test data.');
	await client.end();
}

console.log(
	failures === 0 ? '\n✓ PASS — recurring streams (DB)\n' : `\n✗ FAIL — ${failures} check(s)\n`
);
process.exit(failures === 0 ? 0 : 1);

#!/usr/bin/env tsx
/**
 * Recurring inflow streams (#91) — pure unit tests (no DB).
 *
 *  - streamKey: numbers and references dropped, the payer's name preferred;
 *  - a monthly payslip with a pay rise and a summer bonus is one `income` stream;
 *  - irregular person-to-person payments are not a stream;
 *  - a monthly contribution from a workspace member is suggested as a `transfer`;
 *  - biweekly pay is detected; too few payments, or unstable amounts, are not;
 *  - streams never mix accounts.
 *
 * Run: TSX_TSCONFIG_PATH=tests/_shims/tsconfig.tsx.json npx tsx tests/recurring_streams/run.ts
 */
import {
	detectRecurringStreams,
	streamKey,
	type StreamRow
} from '../../src/lib/server/recurring-streams.js';

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
	if (!ok) failures++;
	console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
}

let seq = 0;
const tx = (
	date: string,
	amount: number,
	description: string,
	opts: Partial<StreamRow> = {}
): StreamRow => ({
	id: `t${++seq}`,
	bankAccountId: 'acc-1',
	accountingDate: new Date(`${date}T00:00:00Z`),
	amount,
	currency: 'EUR',
	description,
	counterparty: null,
	...opts
});
const ctx = { memberNames: ['Jane Partner', 'Adri'] };

console.log('\n── streamKey ──────────────────────────────────────────────────');
check(
	'references and numbers dropped',
	streamKey({ description: 'TRANSF NOMIN /ACME 0042 REF 77812', counterparty: null }) ===
		streamKey({ description: 'TRANSF NOMIN /ACME 0043 REF 99120', counterparty: null })
);
check(
	'counterparty preferred over description',
	streamKey({ description: 'whatever 1', counterparty: 'Jane Partner' }) === 'jane partner'
);
check(
	'accents folded',
	streamKey({ description: 'NÓMINA ÉLITE', counterparty: null }) === 'nomina elite'
);

console.log('\n── monthly payslip ────────────────────────────────────────────');
const payslip = [
	tx('2026-01-26', 3000, 'TRANSF NOMIN /ACME 01'),
	tx('2026-02-26', 3000, 'TRANSF NOMIN /ACME 02'),
	tx('2026-03-25', 3010, 'TRANSF NOMIN /ACME 03'),
	tx('2026-04-27', 3010, 'TRANSF NOMIN /ACME 04'),
	tx('2026-05-26', 3200, 'TRANSF NOMIN /ACME 05'), // pay rise
	tx('2026-06-25', 5400, 'TRANSF NOMIN /ACME 06'), // summer bonus month
	tx('2026-07-27', 3200, 'TRANSF NOMIN /ACME 07')
];
let streams = detectRecurringStreams(payslip, ctx);
check('one stream', streams.length === 1, `${streams.length}`);
check('monthly cadence', streams[0]?.cadence === 'monthly');
check('suggested as income (payslip wording)', streams[0]?.suggestedKind === 'income');
check('all 7 payments in it', streams[0]?.occurrences === 7);
check(
	'median amount ignores the bonus',
	streams[0]?.medianAmount === 3010,
	`${streams[0]?.medianAmount}`
);
check('typical day of month', streams[0]?.dayOfMonth === 26, `${streams[0]?.dayOfMonth}`);

console.log('\n── irregular person-to-person payments ────────────────────────');
streams = detectRecurringStreams(
	[
		tx('2026-01-05', 25, 'PAGO BIZUM DE JOHN'),
		tx('2026-01-09', 60, 'PAGO BIZUM DE JOHN'),
		tx('2026-03-20', 25, 'PAGO BIZUM DE JOHN'),
		tx('2026-07-02', 140, 'PAGO BIZUM DE JOHN')
	],
	ctx
);
check('no stream', streams.length === 0);

console.log('\n── member contribution to a joint account ─────────────────────');
streams = detectRecurringStreams(
	['2026-01-01', '2026-02-01', '2026-03-01', '2026-04-01'].map((d) =>
		tx(d, 570, 'TRANSFERENCIA', { counterparty: 'JANE PARTNER' })
	),
	ctx
);
check('one stream', streams.length === 1);
check('suggested as transfer (payer is a member)', streams[0]?.suggestedKind === 'transfer');

console.log('\n── unknown payer: no hint ─────────────────────────────────────');
streams = detectRecurringStreams(
	['2026-01-03', '2026-02-02', '2026-03-03'].map((d) => tx(d, 67, 'TRANSFER FROM MARY SMITH')),
	ctx
);
check(
	'stream found, kind left to the user',
	streams.length === 1 && streams[0].suggestedKind === null
);

console.log('\n── biweekly pay, thresholds ───────────────────────────────────');
streams = detectRecurringStreams(
	['2026-01-02', '2026-01-16', '2026-01-30', '2026-02-13', '2026-02-27'].map((d) =>
		tx(d, 1200, 'PAYROLL GIGCO')
	),
	ctx
);
check('biweekly cadence', streams[0]?.cadence === 'biweekly');
streams = detectRecurringStreams(
	[tx('2026-01-26', 3000, 'TRANSF NOMIN /ACME'), tx('2026-02-26', 3000, 'TRANSF NOMIN /ACME')],
	ctx
);
check('two payments are not enough', streams.length === 0);
streams = detectRecurringStreams(
	['2026-01-10', '2026-02-10', '2026-03-10', '2026-04-10'].map((d, i) =>
		tx(d, [100, 400, 50, 900][i], 'ACME REFUND')
	),
	ctx
);
check('unstable amounts are not a stream', streams.length === 0);
streams = detectRecurringStreams(
	['2026-01-10', '2026-02-10', '2026-03-10'].map((d) => tx(d, 5, 'INTEREST')),
	ctx
);
check('tiny amounts ignored', streams.length === 0);

console.log('\n── a level change keeps the stream (current level) ────────────');
streams = detectRecurringStreams(
	[
		...['2025-09-01', '2025-10-01', '2025-11-01', '2025-12-01', '2026-01-01'].map((d) =>
			tx(d, 1000, 'JANE PARTNER')
		),
		...['2026-02-01', '2026-03-01', '2026-04-01', '2026-05-01'].map((d) =>
			tx(d, 500, 'JANE PARTNER')
		)
	],
	ctx
);
check('one stream', streams.length === 1);
check(
	'described by its current level',
	streams[0]?.medianAmount === 500,
	`${streams[0]?.medianAmount}`
);
check('current run only', streams[0]?.occurrences === 4, `${streams[0]?.occurrences}`);

console.log('\n── accounts never mix ─────────────────────────────────────────');
streams = detectRecurringStreams(
	[
		tx('2026-01-26', 3000, 'TRANSF NOMIN /ACME'),
		tx('2026-02-26', 3000, 'TRANSF NOMIN /ACME', { bankAccountId: 'acc-2' }),
		tx('2026-03-26', 3000, 'TRANSF NOMIN /ACME')
	],
	ctx
);
check('two in one account + one in another → no stream', streams.length === 0);

console.log(failures === 0 ? '\n✓ all passed' : `\n✗ ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);

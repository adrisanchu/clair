#!/usr/bin/env tsx
/**
 * Link candidate ranking — pure unit tests (no DB): rankLinkCandidates (server/link-ranking.ts).
 *
 * From a payback, dozens of card payments sit closer in time than the expense it pays back; the
 * ranking must still put that expense first, by amount fit, shared names and pairs linked before.
 *
 * Run: TSX_TSCONFIG_PATH=tests/_shims/tsconfig.tsx.json npx tsx tests/link_ranking/run.ts
 */
import { pairKey, rankLinkCandidates, type RankLeg } from '../../src/lib/server/link-ranking.js';

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
	if (!ok) failures++;
	console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
}
const leg = (
	id: string,
	description: string,
	amount: number,
	daysDiff: number,
	openEur = Math.abs(amount)
): RankLeg => ({
	id,
	description,
	amount,
	openEur,
	daysDiff
});
const ctx = { toleranceEur: 1, pastPairs: new Set<string>() };

console.log('\n── from a payback ─────────────────────────────────────────────');
const jane = leg('src', 'TRANSFER FROM JANE DOE', 67, 0);
const noise = [
	leg('n1', 'MERCADONA', -23.4, 0),
	leg('n2', 'LIDL IBIZA', -41.1, 1),
	leg('n3', 'BOLT.EU', -8.9, 1),
	leg('n4', 'Gym membership John Roe', -66.99, 1),
	leg('n5', 'AMAZON', -66.5, 2)
];
const target = leg('wm', 'Gym membership Jane Doe', -66.99, 3);
let ranked = rankLinkCandidates(jane, [...noise, target], ctx);
check(
	'the expense with her name and the right amount is first',
	ranked[0]?.id === 'wm',
	ranked.map((r) => r.id).join(',')
);
check(
	'same amount without the name comes next',
	ranked[1]?.id === 'n4',
	ranked.map((r) => r.id).join(',')
);

console.log('\n── from an expense ────────────────────────────────────────────');
const dinner = leg('dinner', 'Birthday dinner La Taberna', -200, 0, 150); // 50 already back
ranked = rankLinkCandidates(
	dinner,
	[
		leg('salary', 'TRANSF NOMIN ACME', 3000, 2),
		leg('b1', 'PAGO BIZUM DE LAURA', 50, 1),
		leg('r', 'REFUND AMAZON', 12, 0)
	],
	ctx
);
check(
	'a payback that fits what is still open ranks above a closer small refund',
	ranked[0]?.id === 'b1',
	ranked.map((r) => r.id).join(',')
);
check('a payslip that can not fit ranks last', ranked[ranked.length - 1]?.id === 'salary');

ranked = rankLinkCandidates(
	leg('b1', 'PAGO BIZUM DE LAURA', 50, 0),
	[
		leg('c1', 'CAFE CENTRAL', -60, 0),
		leg('c2', 'FARMACIA', -30, 0),
		leg('dinner', 'Birthday dinner La Taberna', -200, 1)
	],
	ctx
);
check(
	'from a Bizum: the dinner it is a quarter of ranks first',
	ranked[0]?.id === 'dinner',
	ranked.map((r) => r.id).join(',')
);

console.log('\n── pairs linked before ────────────────────────────────────────');
const past = {
	toleranceEur: 1,
	pastPairs: new Set([pairKey('TRANSFERENCIA 0412 JOHN', 'GYM MONTHLY FEE 11')])
};
ranked = rankLinkCandidates(
	leg('src', 'TRANSFERENCIA 0519 JOHN', 30, 0),
	[leg('x', 'CAFE CENTRAL', -30, 0), leg('gym', 'GYM MONTHLY FEE 12', -45, 6)],
	past
);
check(
	'last month’s pair outranks an exact amount the same day',
	ranked[0]?.id === 'gym',
	ranked.map((r) => r.id).join(',')
);

console.log('\n── settled rows ───────────────────────────────────────────────');
ranked = rankLinkCandidates(
	jane,
	[leg('paid', 'Gym membership Jane Doe', -66.99, 31, 0), target],
	ctx
);
check('an expense already paid back is left out', ranked.length === 1 && ranked[0].id === 'wm');

console.log('\n── ties ───────────────────────────────────────────────────────');
ranked = rankLinkCandidates(jane, [leg('far', 'SHOP', -10, 9), leg('near', 'SHOP', -10, 2)], ctx);
check('equal evidence: closest in time first', ranked[0]?.id === 'near');

console.log(failures === 0 ? '\n✓ all passed' : `\n✗ ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);

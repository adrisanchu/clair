#!/usr/bin/env tsx
/**
 * Category kind — pure unit tests (no DB).
 *
 * A category's kind (expense / income / investment) decides how its rows count in reports.
 * Covers:
 *  - effectiveKind: own kind, inherited from the parent (subcategory null), override,
 *    missing parent / unknown label → expense;
 *  - kindAfterMove: re-nesting never changes a category's effective kind;
 *  - insights builders count only expense-kind rows as spending (no reliance on the name
 *    "Income"; subcategory overrides respected).
 *
 * Run: npx tsx tests/category_kind/run.ts
 */
import {
	effectiveKind,
	kindAfterMove,
	isCategoryKind,
	groupCategoriesByKind,
	kindOfLabel,
	type CategoryKind
} from '../../src/lib/constants/categories.js';
import {
	buildCategoryBreakdown,
	buildCostGroupDetail,
	buildTimeSeries,
	buildInvestmentSeries,
	buildMoneySummary,
	bucketStart,
	INVESTMENT_SERIES,
	type CategoryLite
} from '../../src/lib/insights.js';
import type { BreakdownSum, BreakdownTimeSum } from '../../src/lib/server/db/queries.js';

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
	if (!ok) failures++;
	console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
}
const k = (kind: CategoryKind | null) => ({ kind });

console.log('\n── effectiveKind ─────────────────────────────────────────────');
check('top-level own kind', effectiveKind(k('income')) === 'income');
check('subcategory null inherits parent', effectiveKind(k(null), k('investment')) === 'investment');
check('subcategory override beats parent', effectiveKind(k('income'), k('investment')) === 'income');
check('null with no parent → expense', effectiveKind(k(null), null) === 'expense');
check('unknown label (no row) → expense', effectiveKind(null) === 'expense');
check('undefined row → expense', effectiveKind(undefined, undefined) === 'expense');

console.log('\n── kindAfterMove ─────────────────────────────────────────────');
// Promote to top level: store the effective kind explicitly.
check('inheriting child promoted keeps parent kind', kindAfterMove(null, k('investment'), null) === 'investment');
check('overriding child promoted keeps own kind', kindAfterMove('income', k('investment'), null) === 'income');
// Nest under a parent: inherit when it matches, else keep as an override.
check('top-level nested under same-kind parent → inherit (null)', kindAfterMove('expense', null, k('expense')) === null);
check('top-level nested under other-kind parent → keeps override', kindAfterMove('expense', null, k('investment')) === 'expense');
check('inheriting child moved between same-kind parents stays null', kindAfterMove(null, k('investment'), k('investment')) === null);
check('inheriting child moved to other-kind parent keeps old kind', kindAfterMove(null, k('income'), k('expense')) === 'income');

console.log('\n── isCategoryKind ────────────────────────────────────────────');
check('accepts the three kinds', ['expense', 'income', 'investment'].every(isCategoryKind));
check('rejects anything else', ![null, undefined, 'transfer', 'Income', 3].some(isCategoryKind));

// ── Insights builders follow kind ─────────────────────────────────────────────
const cat = (
	id: string,
	name: string,
	kind: CategoryKind | null,
	parentId: string | null = null
): CategoryLite => ({ id, name, kind, parentId, color: '#000000', sortOrder: 0 });
const cats: CategoryLite[] = [
	cat('g', 'Groceries', 'expense'),
	cat('i', 'Ingresos', 'income'), // a renamed income category — no name magic
	cat('v', 'Investments', 'investment'),
	cat('f', 'Funds', null, 'v'), // inherits investment
	cat('r', 'Returns', 'income', 'v'), // override: income under an investment parent
	cat('h', 'Home', 'expense'),
	cat('s', 'Side gigs', 'income', 'h') // income override under an expense parent
];
const sums: BreakdownSum[] = [
	{ label: 'Groceries', net: -120 },
	{ label: 'Ingresos', net: 2500 },
	{ label: 'Funds', net: -1840.73 },
	{ label: 'Returns', net: 8.9 },
	{ label: 'Home', net: -300 },
	{ label: 'Side gigs', net: 150 },
	{ label: 'Unmapped bank label', net: -10 },
	{ label: null, net: -5 }
];

console.log('\n── insights: spending excludes non-expense kinds ─────────────');
const donut = buildCategoryBreakdown(sums, cats);
const names = donut.entries.map((e) => e.name).sort();
check(
	'donut keeps expense / unmapped / uncategorized only',
	JSON.stringify(names) === JSON.stringify(['Groceries', 'Home', 'Uncategorized', 'Unmapped bank label']),
	names.join(', ')
);
check('renamed income category ("Ingresos") left out', !names.includes('Ingresos'));
check('investment tree (Funds inherits) left out', !names.includes('Investments'));
check(
	'income subcategory under an expense parent doesn\'t offset its spend',
	donut.entries.find((e) => e.name === 'Home')?.amount === 300
);
check('donut total is spend only', Math.abs(donut.total - 435) < 1e-9, String(donut.total));

const detail = buildCostGroupDetail(sums, cats);
check(
	'cost-group detail excludes the same kinds',
	!detail.entries.some((e) => ['Ingresos', 'Investments'].includes(e.name)) &&
		Math.abs(detail.total - 435) < 1e-9
);

const ts = buildTimeSeries(
	sums.map((s) => ({ ...s, bucket: '2026-01-01' })),
	'category',
	cats,
	() => '#000000'
);
check(
	'timeline series exclude income / investment',
	!ts.series.some((s) => ['Ingresos', 'Investments'].includes(s.name)),
	ts.series.map((s) => s.name).join(', ')
);

// ── Investments series ───────────────────────────────────────────────────────
console.log('\n── insights: investments series ──────────────────────────────');
const near = (a: number | null | undefined, b: number) => a != null && Math.abs(a - b) < 1e-6;
const tsRows: BreakdownTimeSum[] = [
	{ bucket: '2025-05-01', label: 'Funds', net: -6000 }, // buy (inheriting subcategory)
	{ bucket: '2025-05-01', label: 'Groceries', net: -100 }, // unrelated spend
	{ bucket: '2025-08-01', label: 'Returns', net: 8.9 }, // dividend
	{ bucket: '2025-08-01', label: 'Returns', net: -8.87 }, // its reversal
	{ bucket: '2025-11-01', label: 'Investments', net: 1222.57 }, // sale on the parent
	{ bucket: '2026-01-01', label: 'Funds', net: -1840.73 },
	{ bucket: '2026-01-01', label: 'Returns', net: 0.05 }, // interest
	{ bucket: '2026-01-01', label: 'Ingresos', net: 2500 }, // salary: not a return
	{ bucket: '2026-02-01', label: 'Groceries', net: -50 }
];
const inv = buildInvestmentSeries(tsRows, cats);
check('returns a summary when there is investment activity', inv !== null);
check(
	'net invested = purchases − sales',
	near(inv?.totals.netInvested, 6000 - 1222.57 + 1840.73),
	String(inv?.totals.netInvested)
);
check('returns = dividends − reversals + interest (salary excluded)', near(inv?.totals.returns, 0.08), String(inv?.totals.returns));
check(
	'cash yield = returns / net invested',
	near(inv?.totals.yieldPct, (0.08 / (6000 - 1222.57 + 1840.73)) * 100)
);
const investedLine = inv?.series.find((s) => s.name === INVESTMENT_SERIES.invested);
check(
	'net invested line is cumulative across buckets',
	JSON.stringify(investedLine?.points.map((p) => Number(p.value.toFixed(2)))) ===
		JSON.stringify([6000, 6000, 4777.43, 6618.16, 6618.16]),
	investedLine?.points.map((p) => p.value.toFixed(2)).join(' → ')
);

const windowed = buildInvestmentSeries(tsRows, cats, '2026-01-01');
const windowedInvested = windowed?.series.find((s) => s.name === INVESTMENT_SERIES.invested);
check(
	'window keeps only buckets from its start…',
	JSON.stringify(windowed?.buckets) === JSON.stringify(['2026-01-01', '2026-02-01']),
	windowed?.buckets.join(', ')
);
check('…but carries the running total from before it', near(windowedInvested?.points[0].value, 6618.16));
check('totals are all-time, independent of the window', near(windowed?.totals.netInvested, 6618.16));

check(
	'null when there is no investment activity',
	buildInvestmentSeries(tsRows.filter((r) => ['Groceries', 'Ingresos'].includes(r.label ?? '')), cats) === null
);
const noInvestCats = cats.map((c) => (c.id === 'v' ? { ...c, kind: 'expense' as const } : c));
check(
	'returns need an investment parent (income under expense parent ≠ return)',
	buildInvestmentSeries(tsRows, noInvestCats) === null
);

console.log('\n── buildMoneySummary ─────────────────────────────────────────');
// Same sums as the donut test, plus a refund-heavy expense bucket.
const summary = buildMoneySummary([...sums, { label: 'Home', net: 0 }], cats);
check('earned = Σ income-kind (incl. returns and an income sub under an expense parent)', near(summary.earned, 2500 + 8.9 + 150), String(summary.earned));
check('spent = the donut total', near(summary.spent, donut.total), String(summary.spent));
check('invested = −Σ investment-kind', near(summary.invested, 1840.73), String(summary.invested));
const allNet = sums.reduce((t, r) => t + r.net, 0);
check('left over = Σ every net', near(summary.leftOver, allNet), String(summary.leftOver));
check('nothing unexplained when no expense bucket is a net inflow', near(summary.other, 0), String(summary.other));
const withRefund = buildMoneySummary([...sums, { label: 'Groceries', net: 200 }], cats);
check(
	'a net-inflow expense bucket shows up as "other", not as spending',
	near(withRefund.spent, 435 - 120) && near(withRefund.other, 80),
	`spent=${withRefund.spent} other=${withRefund.other}`
);

console.log('\n── groupCategoriesByKind ─────────────────────────────────────');
const sorted = cats.map((c, i) => ({ ...c, sortOrder: 10 - i })); // reverse of declaration order
const groups = groupCategoriesByKind(sorted);
check(
	'groups in expense → income → investment order',
	JSON.stringify(groups.map((g) => g.kind)) === JSON.stringify(['expense', 'income', 'investment'])
);
check(
	'parents sorted by sortOrder within a group',
	JSON.stringify(groups[0].parents.map((p) => p.name)) === JSON.stringify(['Home', 'Groceries'])
);
const invGroup = groups.find((g) => g.kind === 'investment');
check(
	'children stay under their parent, sorted, with their effective kind',
	JSON.stringify(invGroup?.parents[0].children.map((c) => [c.name, c.effectiveKind])) ===
		JSON.stringify([
			['Returns', 'income'],
			['Funds', 'investment']
		])
);
check(
	'an income child under an expense parent stays in Spending',
	groups[0].parents.find((p) => p.name === 'Home')?.children[0]?.effectiveKind === 'income'
);
check(
	'empty groups are dropped',
	JSON.stringify(groupCategoriesByKind(cats.filter((c) => c.id === 'g')).map((g) => g.kind)) ===
		JSON.stringify(['expense'])
);

console.log('\n── kindOfLabel ───────────────────────────────────────────────');
check('top-level label', kindOfLabel('Ingresos', cats) === 'income');
check('inheriting subcategory', kindOfLabel('Funds', cats) === 'investment');
check('overriding subcategory', kindOfLabel('Side gigs', cats) === 'income');
check('unknown label → null (nothing to explain)', kindOfLabel('Unmapped bank label', cats) === null);
check('no label → null', kindOfLabel(null, cats) === null);

console.log('\n── bucketStart (matches Postgres DATE_TRUNC) ─────────────────');
check('month', bucketStart(new Date('2026-06-14T10:00:00Z'), 'month') === '2026-06-01');
check('quarter', bucketStart(new Date('2026-08-20T00:00:00Z'), 'quarter') === '2026-07-01');
check('week starts Monday (Sun → previous Mon)', bucketStart(new Date('2026-12-13T00:00:00Z'), 'week') === '2026-12-07');
check('week on a Monday stays', bucketStart(new Date('2026-12-14T00:00:00Z'), 'week') === '2026-12-14');

console.log('\n──────────────────────────────────────────────────────────────');
if (failures > 0) {
	console.log(` ${failures} assertion(s) FAILED ✗`);
	process.exit(1);
}
console.log(' All assertions passed ✓\n');

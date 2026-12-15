#!/usr/bin/env tsx
/**
 * Pure unit test for the dual y-axis helpers in src/lib/chart-utils.ts: both axes include
 * zero, share the same number of intervals (so right ticks sit on left grid lines), use
 * round steps, and label sub-euro steps with decimals.
 *
 * Run: npx tsx tests/chart_utils/run.ts
 */
import { dualAxisScales, formatAxisEur, thinBucketTicks } from '../../src/lib/chart-utils.js';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
	if (!ok) failures++;
	console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? `  (${detail})` : ''}`);
}
const same = (a: number[], b: number[]) =>
	a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 1e-9);

// Net invested vs returns: the real-world case (46K € vs 33.75 €).
{
	const { left, right } = dualAxisScales([36800, 43500, 46079.12], [0, 12.4, 33.75]);
	check(
		'left: 0–50K in 10K steps',
		same(left.ticks, [0, 10000, 20000, 30000, 40000, 50000]),
		JSON.stringify(left.ticks)
	);
	check(
		'right: 0–50 in 10 steps',
		same(right.ticks, [0, 10, 20, 30, 40, 50]),
		JSON.stringify(right.ticks)
	);
	check('same interval count', left.ticks.length === right.ticks.length);
	check('domains match ticks', left.domain[1] === 50000 && right.domain[1] === 50);
}

// Returns that went negative while the left series is all positive → one interval below zero.
{
	const { left, right } = dualAxisScales([1000, 4000], [-3, 7]);
	check(
		'zero lines coincide (both have one negative interval)',
		left.ticks.indexOf(0) === right.ticks.indexOf(0) && left.ticks.indexOf(0) === 1,
		`${JSON.stringify(left.ticks)} / ${JSON.stringify(right.ticks)}`
	);
	check(
		'right covers −3…7',
		right.domain[0] <= -3 && right.domain[1] >= 7,
		JSON.stringify(right.domain)
	);
}

// No returns at all → a valid, non-empty right axis.
{
	const { right } = dualAxisScales([500, 2000], [0, 0]);
	check(
		'all-zero right series still gets a step',
		right.step > 0 && right.domain[1] > 0,
		JSON.stringify(right)
	);
}

// Tiny returns → sub-euro step, labelled with decimals.
{
	const { right } = dualAxisScales([10000, 20000], [0, 0.3]);
	check('sub-euro step', right.step === 0.1, String(right.step));
	check(
		'sub-euro label',
		formatAxisEur(0.3, right.step) === '0,3 €',
		formatAxisEur(0.3, right.step)
	);
}

check('2.5 € step keeps its decimal', formatAxisEur(7.5, 2.5) === '7,5 €', formatAxisEur(7.5, 2.5));
check(
	'whole-euro step stays compact',
	formatAxisEur(40000, 10000) === '40K €',
	formatAxisEur(40000, 10000)
);

// x-axis label thinning: calendar-aligned strides, never more labels than fit.
{
	const months = (from: string, n: number) =>
		Array.from({ length: n }, (_, i) => {
			const d = new Date(from);
			d.setUTCMonth(d.getUTCMonth() + i);
			return d;
		});
	const ym = (ds: Date[]) => ds.map((d) => d.toISOString().slice(0, 7));

	const all = months('2024-09-01', 28); // Sep 24 … Dec 26 — the "All" range that overlapped
	const fit15 = thinBucketTicks(all, 'month', 15);
	check(
		'28 months in 15 slots → every 2nd month from January (Jan, Mar, May…)',
		fit15.length === 14 && fit15.every((d) => d.getUTCMonth() % 2 === 0),
		ym(fit15).join(' ')
	);
	const fit6 = thinBucketTicks(all, 'month', 6);
	check(
		'28 months in 6 slots → half-years (Jan/Jul)',
		fit6.every((d) => [0, 6].includes(d.getUTCMonth())) && fit6.length <= 6,
		ym(fit6).join(' ')
	);
	const short = months('2026-01-01', 12);
	check('12 months in 15 slots → all labelled', thinBucketTicks(short, 'month', 15).length === 12);
	const two = months('2026-11-01', 2);
	check(
		'never empty',
		thinBucketTicks(two, 'month', 0).length === 1,
		ym(thinBucketTicks(two, 'month', 0)).join(' ')
	);
	const quarters = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(2024, i * 3, 1)));
	const q = thinBucketTicks(quarters, 'quarter', 6);
	check(
		'12 quarters in 6 slots → Q1/Q3',
		q.length === 6 && q.every((d) => [0, 6].includes(d.getUTCMonth())),
		ym(q).join(' ')
	);
}

console.log(failures === 0 ? '\n✓ PASS — chart_utils\n' : `\n✗ FAIL — ${failures} case(s)\n`);
process.exit(failures === 0 ? 0 : 1);

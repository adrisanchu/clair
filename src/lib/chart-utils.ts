import { addWeeks, addMonths, addQuarters, format, getQuarter, getYear } from 'date-fns';
import type { Granularity } from '$lib/server/db/queries.js';

export interface ProjectedPoint {
	bucket: string;
	cumulativeBalance: number;
	isProjected: true;
}

// ---------------------------------------------------------------------------
// Shared axis / tooltip formatters (reused by BalanceChart + insights timeline)
// ---------------------------------------------------------------------------

/** Short x-axis tick per granularity, e.g. "Mar 5" / "Mar 26" / "Q1 '26". */
export function formatBucketTick(date: Date, granularity: Granularity): string {
	if (granularity === 'week') return format(date, 'MMM d');
	// Shorten quarter label so 4 labels always fit: "Q1 '26"
	if (granularity === 'quarter') return `Q${getQuarter(date)} '${String(getYear(date)).slice(2)}`;
	return format(date, 'MMM yy');
}

/** Full tooltip label per granularity, e.g. "5 Mar 2026" / "March 2026" / "Q1 2026". */
export function formatBucketLabel(date: Date, granularity: Granularity): string {
	if (granularity === 'week') return format(date, 'd MMM yyyy');
	if (granularity === 'quarter') return `Q${getQuarter(date)} ${getYear(date)}`;
	return format(date, 'MMMM yyyy');
}

/** Compact EUR for y-axis — avoids the Spanish "mil €" ambiguity by using a K suffix. */
export function formatCompactEur(v: number): string {
	const abs = Math.abs(v);
	const sign = v < 0 ? '-' : '';
	if (abs >= 1000) {
		const k = abs / 1000;
		return `${sign}${k.toLocaleString('es-ES', { maximumFractionDigits: 1 })}K €`;
	}
	return `${sign}${abs.toLocaleString('es-ES', { maximumFractionDigits: 0 })} €`;
}

/** Minimum horizontal room per x-axis label ("Sep 25" + a gap), in px. */
export const BUCKET_TICK_MIN_WIDTH = 64;

// Label strides that land on calendar boundaries: every 2nd month, quarters, halves, Januaries.
const TICK_STRIDES: Record<Exclude<Granularity, 'week'>, number[]> = {
	month: [1, 2, 3, 6, 12],
	quarter: [1, 2, 4]
};

/**
 * Month/quarter bucket dates to label on the x-axis so at most `maxTicks` fit. Uses the
 * smallest calendar-aligned stride that fits (e.g. 28 months in 15 slots → every 2nd
 * month, on even months), so labels never overlap and always read as round dates.
 */
export function thinBucketTicks(
	dates: Date[],
	granularity: Exclude<Granularity, 'week'>,
	maxTicks: number
): Date[] {
	const strides = TICK_STRIDES[granularity];
	const index = (d: Date) =>
		granularity === 'month' ? d.getUTCMonth() : Math.floor(d.getUTCMonth() / 3);
	for (const stride of strides) {
		const picked = stride === 1 ? dates : dates.filter((d) => index(d) % stride === 0);
		if (picked.length > 0 && picked.length <= Math.max(1, maxTicks)) return picked;
	}
	// Even yearly labels don't fit (very narrow or very long range): every nth January / Q1.
	const yearly = dates.filter((d) => index(d) === 0);
	if (yearly.length === 0) return dates.slice(0, 1);
	const every = Math.ceil(yearly.length / Math.max(1, maxTicks));
	return yearly.filter((_, i) => i % every === 0);
}

// ---------------------------------------------------------------------------
// Dual y-axis: two value ranges sharing one set of grid lines
// ---------------------------------------------------------------------------

export interface AxisScale {
	domain: [number, number];
	ticks: number[];
	step: number;
}

/** Smallest "round" step (1, 2, 2.5 or 5 × 10^k) that is ≥ `raw`. */
function niceStepAtLeast(raw: number): number {
	if (!(raw > 0)) return 1;
	const pow = 10 ** Math.floor(Math.log10(raw));
	for (const m of [1, 2, 2.5, 5]) if (m * pow >= raw * (1 - 1e-9)) return m * pow;
	return 10 * pow;
}

/**
 * Domains and ticks for a chart with a left and a right y-axis (e.g. net invested vs
 * returns, whose sizes differ by orders of magnitude). Both axes include 0 and share the
 * same number of intervals, so every right tick sits on a left grid line and the zero
 * lines coincide. The left axis gets ~`targetTicks` round steps; the right axis gets the
 * smallest round step that fits its values in those same intervals.
 */
export function dualAxisScales(
	left: number[],
	right: number[],
	targetTicks = 5
): { left: AxisScale; right: AxisScale } {
	const lLo = Math.min(0, ...left);
	const lHi = Math.max(0, ...left);
	const rLo = Math.min(0, ...right);
	const rHi = Math.max(0, ...right);

	const lStep = niceStepAtLeast((lHi - lLo) / targetTicks);
	let nNeg = Math.ceil(-lLo / lStep - 1e-9);
	let nPos = Math.ceil(lHi / lStep - 1e-9);
	// The right series may need a side of zero the left one doesn't use.
	if (rLo < 0 && nNeg === 0) nNeg = 1;
	if (rHi > 0 && nPos === 0) nPos = 1;
	if (nNeg + nPos === 0) nPos = 1;

	const rStep = niceStepAtLeast(Math.max(nPos ? rHi / nPos : 0, nNeg ? -rLo / nNeg : 0));

	const axis = (step: number): AxisScale => ({
		domain: [nNeg ? -nNeg * step : 0, nPos * step],
		ticks: Array.from({ length: nNeg + nPos + 1 }, (_, i) => (i - nNeg) * step || 0),
		step
	});
	return { left: axis(lStep), right: axis(rStep) };
}

/** EUR axis label; compact ("40K €") for whole-euro steps, up to 2 decimals otherwise (2,5 €). */
export function formatAxisEur(v: number, step: number): string {
	if (Number.isInteger(step) || step >= 1000) return formatCompactEur(v);
	return `${v.toLocaleString('es-ES', { maximumFractionDigits: 2 })} €`;
}

const adders: Record<Granularity, (date: Date, amount: number) => Date> = {
	week: addWeeks,
	month: addMonths,
	quarter: addQuarters
};

/**
 * Build a linear projection from the last actual data point to year-end.
 * Returns an empty array if there are fewer than 2 actual points.
 */
export function buildProjection(
	actual: Array<{ bucket: string; cumulativeBalance: number }>,
	granularity: Granularity,
	endDate: Date = new Date(new Date().getFullYear(), 11, 31)
): ProjectedPoint[] {
	if (actual.length < 2) return [];

	const first = actual[0];
	const last = actual[actual.length - 1];
	const avgChangePerBucket =
		(last.cumulativeBalance - first.cumulativeBalance) / (actual.length - 1);

	const add = adders[granularity];
	const points: ProjectedPoint[] = [];
	let step = 1;
	// eslint-disable-next-line no-constant-condition
	while (true) {
		const bucketDate = add(new Date(last.bucket), step);
		if (bucketDate > endDate) break;
		points.push({
			bucket: bucketDate.toISOString().slice(0, 10),
			cumulativeBalance: last.cumulativeBalance + avgChangePerBucket * step,
			isProjected: true
		});
		step++;
	}

	// Always anchor the projection to endDate so the chart domain ends there for all
	// granularities. Without this, quarterly's last bucket (Oct 1) causes scaleUtc.nice(4)
	// to extend the domain to Jan 1 next year, leaving a blank strip on the right.
	const lastBucketDate =
		points.length > 0 ? new Date(points[points.length - 1].bucket) : new Date(last.bucket);
	if (lastBucketDate < endDate) {
		const lastBalance =
			points.length > 0 ? points[points.length - 1].cumulativeBalance : last.cumulativeBalance;
		// Use the actual next-step duration from the last bucket to get the correct fraction
		const nextBucketDate = add(lastBucketDate, 1);
		const bucketDurationMs = nextBucketDate.getTime() - lastBucketDate.getTime();
		const fraction = (endDate.getTime() - lastBucketDate.getTime()) / bucketDurationMs;
		points.push({
			bucket: endDate.toISOString().slice(0, 10),
			cumulativeBalance: lastBalance + avgChangePerBucket * fraction,
			isProjected: true
		});
	}

	return points;
}

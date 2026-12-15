<script lang="ts">
	import { Axis, LineChart } from 'layerchart';
	import { scaleLinear, scaleUtc } from 'd3-scale';
	// Monotone (not natural/cardinal) — smooth but never overshoots between points, so a
	// line can't dip below a value it never reached (avoids implying costs went negative).
	import { curveMonotoneX } from 'd3-shape';
	import * as Chart from '$lib/components/ui/chart/index.js';
	import {
		BUCKET_TICK_MIN_WIDTH,
		dualAxisScales,
		formatAxisEur,
		formatBucketTick,
		formatBucketLabel,
		formatCompactEur,
		thinBucketTicks
	} from '$lib/chart-utils.js';
	import { cn } from '$lib/utils.js';
	import type { Granularity } from '$lib/server/db/queries.js';
	import type { SeriesLine } from '$lib/insights.js';

	interface Props {
		buckets: string[];
		series: SeriesLine[]; // already filtered to the selected series
		granularity: Granularity;
		/**
		 * Names of series plotted against a second y-axis on the right, for values much
		 * smaller than the rest (e.g. returns vs net invested). Ignored unless at least one
		 * series stays on the left.
		 */
		rightSeries?: string[];
		class?: string;
	}

	let { buckets, series, granularity, rightSeries = [], class: cls = '' }: Props = $props();

	// Render the chart only after mount, so the first client render matches the SSR
	// placeholder — gating on `browser` would diverge and cause a hydration mismatch
	// that intermittently breaks the layerchart mount.
	let mounted = $state(false);
	$effect(() => {
		mounted = true;
	});

	// Wide-format rows: one row per bucket with a column per series, plus a real Date for the x-axis.
	// Values stay raw here (the tooltip reads them); right-axis series are rescaled in their accessor.
	const data = $derived(
		buckets.map((b, i) => {
			const row: Record<string, number | Date> = { date: new Date(b) };
			for (const s of series) row[s.name] = s.points[i]?.value ?? 0;
			return row;
		})
	);

	const isRight = (name: string) => rightSeries.includes(name);
	const leftLines = $derived(series.filter((s) => !isRight(s.name)));
	const rightLines = $derived(series.filter((s) => isRight(s.name)));
	const dual = $derived(leftLines.length > 0 && rightLines.length > 0);

	const values = (lines: SeriesLine[]) => lines.flatMap((s) => s.points.map((p) => p.value));
	const axes = $derived(dual ? dualAxisScales(values(leftLines), values(rightLines)) : null);

	// Right-axis values → left-axis units, so every line shares the chart's y scale (and its
	// highlight points land on the line). Both domains have the same intervals, so it's linear.
	const rightToLeft = $derived(
		axes ? scaleLinear().domain(axes.right.domain).range(axes.left.domain) : null
	);

	const seriesConfig = $derived(
		series.map((s) => {
			const toLeft = rightToLeft;
			return {
				key: s.name,
				label: s.name,
				color: s.color,
				...(toLeft && isRight(s.name)
					? { value: (d: Record<string, number | Date>) => toLeft(d[s.name] as number) }
					: {})
			};
		})
	);

	const chartConfig = $derived(
		Object.fromEntries(series.map((s) => [s.name, { label: s.name, color: s.color }]))
	);

	// Month/quarter ticks sit exactly on buckets (a tight domain otherwise makes d3 emit
	// several ticks that round to the same "Mar 26" label), thinned to calendar-aligned
	// strides so long ranges ("All") don't overlap. Weekly buckets fall back to auto
	// tick-spacing that layerchart reduces to fit the width.
	let width = $state(0);
	const maxXTicks = $derived(width > 0 ? Math.floor(width / BUCKET_TICK_MIN_WIDTH) : 12);
	const xTickValues = $derived(data.map((d) => d.date as Date));
	const xTicks = $derived(
		granularity === 'week' ? undefined : thinBucketTicks(xTickValues, granularity, maxXTicks)
	);
	const xTickSpacing = $derived(granularity === 'week' ? 70 : undefined);
	const xAxisProps = $derived({
		format: (v: Date) => formatBucketTick(v, granularity),
		ticks: xTicks,
		tickSpacing: xTickSpacing
	});

	// Tooltip shows the raw value from the row, not the rescaled one the line is drawn at.
	function tooltipValue(
		value: unknown,
		item: { key: string },
		row: Record<string, unknown> | null
	) {
		const raw = row?.[item.key];
		const v = typeof raw === 'number' ? raw : Number(value);
		return v.toLocaleString('es-ES', { style: 'currency', currency: 'EUR' });
	}
</script>

{#if dual}
	<div class="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-text-secondary">
		{#each leftLines as s (s.name)}
			<span class="flex items-center gap-1.5">
				<span class="size-2.5 rounded-[2px]" style="background-color: {s.color}"></span>
				{s.name} <span class="text-text-tertiary">(left axis)</span>
			</span>
		{/each}
		{#each rightLines as s (s.name)}
			<span class="flex items-center gap-1.5">
				<span class="size-2.5 rounded-[2px]" style="background-color: {s.color}"></span>
				{s.name} <span class="text-text-tertiary">(right axis)</span>
			</span>
		{/each}
	</div>
{/if}

<div bind:clientWidth={width}>
	<Chart.Container config={chartConfig} class={cn('aspect-auto h-56 md:h-64', cls)}>
		{#if mounted && series.length > 0 && buckets.length > 0}
			{#if axes}
				{@const left = axes.left}
				{@const right = axes.right}
				<LineChart
					{data}
					x="date"
					xScale={scaleUtc()}
					yDomain={left.domain}
					series={seriesConfig}
					legend={false}
					padding={{ top: 4, left: 20, bottom: 20, right: 44 }}
					props={{
						grid: { yTicks: left.ticks },
						spline: { curve: curveMonotoneX, class: 'stroke-2' }
					}}
				>
					{#snippet axis({ context })}
						<Axis
							placement="left"
							ticks={left.ticks}
							format={(v: number) => formatAxisEur(v, left.step)}
						/>
						<Axis placement="bottom" {...xAxisProps} />
						<Axis
							placement="right"
							scale={scaleLinear().domain(right.domain).range(context.yScale.range())}
							ticks={right.ticks}
							format={(v: number) => formatAxisEur(v, right.step)}
						/>
					{/snippet}
					{#snippet tooltip()}
						<Chart.Tooltip
							labelFormatter={(v: Date) => formatBucketLabel(v, granularity)}
							valueFormatter={tooltipValue}
						/>
					{/snippet}
				</LineChart>
			{:else}
				<LineChart
					{data}
					x="date"
					xScale={scaleUtc()}
					series={seriesConfig}
					legend={false}
					props={{
						xAxis: xAxisProps,
						yAxis: { format: (v: number) => formatCompactEur(v) },
						spline: { curve: curveMonotoneX, class: 'stroke-2' }
					}}
				>
					{#snippet tooltip()}
						<Chart.Tooltip labelFormatter={(v: Date) => formatBucketLabel(v, granularity)} />
					{/snippet}
				</LineChart>
			{/if}
		{:else}
			<div class="flex h-full w-full items-center justify-center text-sm text-text-tertiary">
				Select at least one series to plot.
			</div>
		{/if}
	</Chart.Container>
</div>

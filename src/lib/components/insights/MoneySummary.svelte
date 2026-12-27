<!--
	"Where the money went" for the selected range: Earned · Spent · Invested · Left over.
	One figure per category kind, so it answers the question the donut alone can't: how
	spending compares with what came in and what was put aside. Spent is the donut's total.
-->
<script lang="ts">
	import Amount from '$lib/components/Amount.svelte';
	import KindMark from '$lib/components/KindMark.svelte';
	import type { CategoryKind } from '$lib/constants/categories';
	import type { MoneySummary } from '$lib/insights.js';

	interface Props {
		summary: MoneySummary;
		/** Show Invested even at 0 once the workspace has investment categories. */
		showInvested: boolean;
	}
	let { summary, showInvested }: Props = $props();

	interface Figure {
		label: string;
		value: number;
		kind?: CategoryKind;
		/** Colour by sign (green in, red out); flows that are always one way stay neutral. */
		colorize: boolean;
		hint: string;
	}

	const figures = $derived<Figure[]>([
		{
			label: 'Earned',
			value: summary.earned,
			kind: 'income' as const,
			colorize: false,
			hint: 'Income categories: salary, interest, dividends…'
		},
		{
			label: 'Spent',
			value: summary.spent,
			kind: 'expense' as const,
			colorize: false,
			hint: 'Spending categories, the same total as the chart below'
		},
		...(showInvested || Math.abs(summary.invested) >= 0.005
			? [
					{
						label: 'Invested',
						value: summary.invested,
						kind: 'investment' as const,
						colorize: false,
						hint: 'Investment categories: purchases − sales'
					}
				]
			: []),
		{
			label: 'Left over',
			value: summary.leftOver,
			colorize: true,
			hint: 'Everything that came in minus everything that went out, transfers aside'
		}
	]);

	const showOther = $derived(Math.abs(summary.other) >= 1);
</script>

<section aria-label="Where the money went" class="mb-8">
	<div
		class="grid grid-cols-2 overflow-hidden rounded-xl border border-border bg-surface shadow-sm {figures.length ===
		4
			? 'md:grid-cols-4'
			: 'md:grid-cols-3'}"
	>
		{#each figures as f, i (f.label)}
			<div
				class="flex flex-col gap-1.5 border-border px-4 py-4 md:px-5 {i % 2 === 1
					? 'border-l'
					: ''} {i >= 2 ? 'border-t md:border-t-0' : ''} {i > 0 ? 'md:border-l' : ''}"
				title={f.hint}
			>
				<p
					class="flex items-center gap-1.5 text-xs font-semibold tracking-widest text-text-tertiary uppercase"
				>
					{#if f.kind}
						<KindMark kind={f.kind} size={12} showExpense />
					{/if}
					{f.label}
				</p>
				<Amount
					value={f.value}
					size="lg"
					colorize={f.colorize}
					showSign={f.colorize || f.value < 0}
				/>
			</div>
		{/each}
	</div>
	{#if showOther}
		<p class="mt-2 px-1 text-xs text-text-tertiary">
			Left over includes <Amount
				value={summary.other}
				size="xs"
				colorize={false}
				class="text-text-secondary"
			/> of money in that isn't tagged as income: uncategorised, or refunds larger than the spending in
			their category.
		</p>
	{/if}
</section>

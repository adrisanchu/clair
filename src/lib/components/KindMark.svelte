<!--
	The marker for a category kind, the same everywhere: pickers, the table chip, the
	transaction sheet, the Transactions tabs, the Insights summary and Settings.
	Income = money in, investment = an asset growing, expense = money out. Individual rows
	leave expense unmarked (spending is the default); `showExpense` draws it for section
	headers and summaries. Inherits the text colour unless `class` sets one.
-->
<script lang="ts">
	import { ArrowDownLeft, ArrowUpRight, TrendingUp } from '@lucide/svelte';
	import { cn } from '$lib/utils';
	import {
		CATEGORY_KIND_EFFECT,
		CATEGORY_KIND_GROUP_LABELS,
		type CategoryKind
	} from '$lib/constants/categories';

	interface Props {
		kind: CategoryKind;
		size?: number;
		/** Show the group label ("Income", "Investments", "Spending") next to the glyph. */
		withLabel?: boolean;
		/** Replaces the group label (implies `withLabel`), e.g. "Counts as income". */
		label?: string;
		/** Replaces the default tooltip (the kind's effect). */
		title?: string;
		/** Draw the expense glyph too (headers, summaries). Rows leave it out. */
		showExpense?: boolean;
		class?: string;
	}
	let {
		kind,
		size = 12,
		withLabel = false,
		label,
		title,
		showExpense = false,
		class: className
	}: Props = $props();

	const Icon = $derived(
		kind === 'income' ? ArrowDownLeft : kind === 'investment' ? TrendingUp : ArrowUpRight
	);
	const visible = $derived(kind !== 'expense' || showExpense);
</script>

{#if visible}
	<span
		class={cn('inline-flex shrink-0 items-center gap-1', className)}
		title={title ?? CATEGORY_KIND_EFFECT[kind]}
	>
		<Icon {size} strokeWidth={2.25} aria-hidden="true" class="shrink-0" />
		{#if label || withLabel}
			<span>{label ?? CATEGORY_KIND_GROUP_LABELS[kind]}</span>
		{:else}
			<span class="sr-only">{CATEGORY_KIND_GROUP_LABELS[kind]}</span>
		{/if}
	</span>
{/if}

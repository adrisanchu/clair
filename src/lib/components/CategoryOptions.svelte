<!--
	The category tree inside a picker popover (the table chip's CategorySelector and the
	add-transaction CategoryPicker), grouped by kind: Spending / Income / Investments, so the
	effect of a choice is visible while choosing. With a single group the headers are left
	out and the list looks like a plain tree. A subcategory that counts differently from its
	parent carries the kind glyph.
-->
<script lang="ts">
	import { Check } from '@lucide/svelte';
	import KindMark from '$lib/components/KindMark.svelte';
	import { cn } from '$lib/utils';
	import { groupCategoriesByKind } from '$lib/constants/categories';
	import type { CategoryRow } from '$lib/types';

	interface Props {
		categories: CategoryRow[];
		/** Currently selected category name. */
		selected: string | null;
		onselect: (name: string) => void;
		/** Trailing check on the selected row. */
		showCheck?: boolean;
		emptyText?: string;
	}
	let {
		categories,
		selected,
		onselect,
		showCheck = false,
		emptyText = 'No categories yet'
	}: Props = $props();

	const groups = $derived(groupCategoriesByKind(categories));
	const showHeaders = $derived(groups.length > 1);

	const rowClass = (name: string) =>
		cn(
			'flex w-full items-center gap-2 rounded-md py-1.5 pr-2.5 text-left text-xs outline-none hover:bg-surface-sunken focus-visible:bg-surface-sunken',
			selected === name ? 'font-medium text-text-primary' : 'text-text-secondary'
		);
</script>

{#each groups as group, gi (group.kind)}
	{#if showHeaders}
		{#if gi > 0}
			<div class="-mx-1 my-1 h-px bg-border"></div>
		{/if}
		<div
			class="px-2.5 pt-1.5 pb-1 text-[10px] font-medium tracking-wide text-text-tertiary uppercase"
		>
			<KindMark kind={group.kind} size={11} withLabel showExpense />
		</div>
	{/if}
	{#each group.parents as parent (parent.id)}
		<button
			type="button"
			onclick={() => onselect(parent.name)}
			class={cn(rowClass(parent.name), 'pl-2.5')}
		>
			<span class="h-1.5 w-1.5 shrink-0 rounded-full" style="background-color: {parent.color}"
			></span>
			<span class="min-w-0 flex-1 truncate">{parent.name}</span>
			{#if showCheck && selected === parent.name}
				<Check size={13} class="shrink-0 text-primary-500" />
			{/if}
		</button>
		{#each parent.children as child (child.id)}
			<button
				type="button"
				onclick={() => onselect(child.name)}
				class={cn(rowClass(child.name), 'pl-6')}
			>
				<span class="h-1.5 w-1.5 shrink-0 rounded-full" style="background-color: {child.color}"
				></span>
				<span class="min-w-0 flex-1 truncate">{child.name}</span>
				{#if child.effectiveKind !== group.kind}
					<KindMark kind={child.effectiveKind} size={11} showExpense class="text-text-tertiary" />
				{/if}
				{#if showCheck && selected === child.name}
					<Check size={13} class="shrink-0 text-primary-500" />
				{/if}
			</button>
		{/each}
	{/each}
{/each}

{#if groups.length === 0}
	<p class="px-2.5 py-2 text-xs text-text-tertiary">{emptyText}</p>
{/if}

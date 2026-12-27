<script lang="ts">
	import * as Popover from '$lib/components/ui/popover';
	import { Tag, ChevronsUpDown } from '@lucide/svelte';
	import CategoryOptions from '$lib/components/CategoryOptions.svelte';
	import KindMark from '$lib/components/KindMark.svelte';
	import { kindOfLabel } from '$lib/constants/categories';
	import { cn } from '$lib/utils';
	import type { CategoryRow } from '$lib/types';

	interface Props {
		/** Currently selected category name (or null). Bindable — the parent owns
		 *  persistence; this component only edits the value (mirrors CostGroupSelector). */
		value?: string | null;
		categories: CategoryRow[];
		disabled?: boolean;
	}
	let { value = $bindable(null), categories, disabled = false }: Props = $props();

	let open = $state(false);

	const selected = $derived(categories.find((c) => c.name === value) ?? null);
	const selectedKind = $derived(kindOfLabel(value, categories));

	function select(name: string | null) {
		open = false;
		value = name;
	}
</script>

<Popover.Root bind:open>
	<Popover.Trigger
		class={cn(
			'flex h-9 w-full items-center justify-between gap-2 rounded-md border border-input bg-transparent px-2.5 py-1.5 text-sm shadow-xs transition-[color,box-shadow] outline-none',
			'focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50',
			disabled && 'pointer-events-none opacity-50'
		)}
		{disabled}
	>
		<span class="flex min-w-0 items-center gap-2">
			{#if selected}
				<span class="h-2.5 w-2.5 shrink-0 rounded-full" style="background-color: {selected.color}"
				></span>
				<span class="truncate text-text-primary">{selected.name}</span>
				{#if selectedKind}
					<KindMark kind={selectedKind} size={12} withLabel class="text-xs text-text-tertiary" />
				{/if}
			{:else if value}
				<!-- Assigned to a name with no registry entry — still show it. -->
				<Tag size={13} class="shrink-0 text-text-tertiary" />
				<span class="truncate text-text-primary">{value}</span>
			{:else}
				<Tag size={13} class="shrink-0 text-text-tertiary" />
				<span class="text-text-tertiary">No category</span>
			{/if}
		</span>
		<ChevronsUpDown size={14} class="shrink-0 text-text-tertiary" />
	</Popover.Trigger>

	<Popover.Content
		class="z-50 max-h-72 w-64 gap-1 overflow-y-auto rounded-lg border border-border bg-surface p-1 shadow-md"
		align="start"
		sideOffset={4}
	>
		<!-- Clear option — only when something is assigned -->
		{#if value}
			<button
				type="button"
				onclick={() => select(null)}
				class="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-text-tertiary outline-none hover:bg-surface-sunken"
			>
				<Tag size={13} class="shrink-0" />
				No category
			</button>
			<div class="-mx-1 my-1 h-px bg-border"></div>
		{/if}

		<!-- Category tree, grouped by kind -->
		<CategoryOptions
			{categories}
			selected={value}
			onselect={select}
			showCheck
			emptyText="No categories yet. Create them in Settings."
		/>
	</Popover.Content>
</Popover.Root>

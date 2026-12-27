<script lang="ts" module>
	import type { CategoryKind } from '$lib/constants/categories';
	import type { TxFilter } from '$lib/server/db/queries';

	export interface TxFacetSelection {
		/** Which rows to show: All, Expenses, Income… (one at a time). */
		view: TxFilter;
		accountIds: string[];
		/** Category names as ticked (a parent implies its children server-side). */
		categories: string[];
		/** Cost-group names. */
		costGroups: string[];
	}

	export interface TxViewOption {
		key: TxFilter;
		label: string;
		count: number;
		kind?: CategoryKind;
	}
</script>

<!--
	Every way to narrow the ledger, in one panel: which rows to show (All, Expenses, Income…)
	plus accounts, categories and cost groups. Changes are drafts until Apply.
	A popover anchored to the button on desktop; a full-screen sheet on phones, where a
	popover would cover the table and leave little room for the lists.
-->
<script lang="ts">
	import { SvelteSet } from 'svelte/reactivity';
	import { Funnel } from '@lucide/svelte';
	import * as Popover from '$lib/components/ui/popover';
	import * as Sheet from '$lib/components/ui/sheet';
	import { Button, buttonVariants } from '$lib/components/ui/button';
	import CheckboxList, { type CheckboxListItem } from '$lib/components/CheckboxList.svelte';
	import KindMark from '$lib/components/KindMark.svelte';
	import { IsMobile } from '$lib/hooks/is-mobile.svelte';
	import { cn } from '$lib/utils';
	import type { CategoryRow, CostGroupRow } from '$lib/types';

	interface Props {
		views: TxViewOption[];
		accounts: { id: string; displayName: string }[];
		categories: CategoryRow[];
		costGroups: CostGroupRow[];
		selected: TxFacetSelection;
		onapply: (next: TxFacetSelection) => void;
	}

	let { views, accounts, categories, costGroups, selected, onapply }: Props = $props();

	/** Rows shown per list before "Show all". */
	const LIST_LIMIT = 5;

	const isMobile = new IsMobile();
	let open = $state(false);

	// Drafts — reset from the URL-backed selection on every open, so closing without
	// Apply discards changes.
	let draftView = $state<TxFilter>('all');
	const draftAccounts = new SvelteSet<string>();
	const draftCategories = new SvelteSet<string>();
	const draftCostGroups = new SvelteSet<string>();

	function resetDrafts(from: TxFacetSelection) {
		draftView = from.view;
		draftAccounts.clear();
		draftCategories.clear();
		draftCostGroups.clear();
		for (const id of from.accountIds) draftAccounts.add(id);
		for (const name of from.categories) draftCategories.add(name);
		for (const name of from.costGroups) draftCostGroups.add(name);
	}

	function handleOpenChange(next: boolean) {
		if (next) resetDrafts(selected);
	}

	const parentNameById = $derived(
		new Map(categories.filter((c) => !c.parentId).map((c) => [c.id, c.name]))
	);

	const accountItems = $derived<CheckboxListItem[]>(
		accounts.map((a) => ({ id: a.id, label: a.displayName }))
	);

	// Parent followed by its children, so a flat list with indented children reads as a tree.
	const orderedCategories = $derived(
		categories
			.filter((c) => !c.parentId)
			.flatMap((p) => [p, ...categories.filter((c) => c.parentId === p.id)])
	);

	const categoryItems = $derived<CheckboxListItem[]>(
		orderedCategories.map((c) => {
			const parentName = c.parentId ? parentNameById.get(c.parentId) : undefined;
			return {
				id: c.name,
				label: c.name,
				color: c.color,
				indent: !!c.parentId,
				implied: !!parentName && draftCategories.has(parentName)
			};
		})
	);

	const costGroupItems = $derived<CheckboxListItem[]>(
		costGroups.map((g) => ({ id: g.name, label: g.name, color: g.color }))
	);

	const activeCount = $derived(
		(selected.view !== 'all' ? 1 : 0) +
			selected.accountIds.length +
			selected.categories.length +
			selected.costGroups.length
	);
	const draftCount = $derived(
		(draftView !== 'all' ? 1 : 0) + draftAccounts.size + draftCategories.size + draftCostGroups.size
	);

	function apply() {
		// Drop children already covered by a ticked parent — keeps the URL minimal.
		const cats = categories
			.filter((c) => draftCategories.has(c.name))
			.filter((c) => {
				const parentName = c.parentId ? parentNameById.get(c.parentId) : undefined;
				return !(parentName && draftCategories.has(parentName));
			})
			.map((c) => c.name);

		onapply({
			view: draftView,
			accountIds: accounts.filter((a) => draftAccounts.has(a.id)).map((a) => a.id),
			categories: cats,
			costGroups: costGroups.filter((g) => draftCostGroups.has(g.name)).map((g) => g.name)
		});
		open = false;
	}

	function reset() {
		resetDrafts({ view: 'all', accountIds: [], categories: [], costGroups: [] });
	}

	const triggerClass = $derived(
		cn(
			buttonVariants({ variant: 'outline', size: 'sm' }),
			'gap-1.5',
			activeCount > 0 && 'border-primary-300 bg-primary-50 text-primary-600 hover:bg-primary-100'
		)
	);
</script>

{#snippet triggerContent()}
	<Funnel size={13} class={activeCount > 0 ? '' : 'text-muted-foreground'} />
	Filters
	{#if activeCount > 0}
		<span
			class="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary-500 px-1 text-[10px] font-bold text-white"
		>
			{activeCount}
		</span>
	{/if}
{/snippet}

{#snippet showSection()}
	<!-- Which rows to show: one choice, like the tabs it replaces -->
	<div class="border-b border-border px-3 pt-2.5 pb-3 sm:col-span-2">
		<p
			id="tx-view-label"
			class="mb-2 text-[11px] font-semibold tracking-widest text-text-tertiary uppercase"
		>
			Show
		</p>
		<div class="flex flex-wrap gap-1.5" role="radiogroup" aria-labelledby="tx-view-label">
			{#each views as view (view.key)}
				{@const active = draftView === view.key}
				<button
					type="button"
					role="radio"
					aria-checked={active}
					onclick={() => (draftView = view.key)}
					class={cn(
						buttonVariants({ size: 'sm' }),
						'h-7 gap-1.5 rounded-full px-2.5 text-xs',
						active
							? 'border-transparent bg-primary-500 text-white hover:bg-primary-solid-hover'
							: 'border-border bg-transparent text-text-secondary hover:bg-surface-sunken hover:text-text-primary'
					)}
				>
					{#if view.kind}
						<KindMark kind={view.kind} size={12} />
					{/if}
					{view.label}
					{#if view.key === 'review' && view.count > 0}
						<span
							class={cn(
								'flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold',
								active ? 'bg-white/25 text-white' : 'bg-danger-500 text-white'
							)}
						>
							{view.count}
						</span>
					{:else}
						<span
							class={cn('font-mono tabular-nums', active ? 'text-white/75' : 'text-text-tertiary')}
						>
							{view.count}
						</span>
					{/if}
				</button>
			{/each}
		</div>
	</div>
{/snippet}

{#snippet lists(stacked: boolean)}
	<CheckboxList
		title="Accounts"
		items={accountItems}
		selected={draftAccounts}
		size="sm"
		limit={LIST_LIMIT}
		listClass="py-1"
		class={cn('border-b border-border', !stacked && 'overflow-y-auto sm:col-start-1')}
	/>
	<CheckboxList
		title="Categories"
		items={categoryItems}
		selected={draftCategories}
		size="sm"
		limit={LIST_LIMIT}
		listClass="py-1"
		class={cn(
			'border-b border-border',
			!stacked &&
				'overflow-y-auto sm:col-start-2 sm:row-span-2 sm:row-start-2 sm:border-b-0 sm:border-l'
		)}
	/>
	<CheckboxList
		title="Cost groups"
		items={costGroupItems}
		selected={draftCostGroups}
		size="sm"
		limit={LIST_LIMIT}
		listClass="py-1"
		class={cn(!stacked && 'overflow-y-auto sm:col-start-1 sm:row-start-3')}
	/>
{/snippet}

{#snippet footer()}
	<div class="flex shrink-0 items-center justify-between gap-2 border-t border-border px-3 py-2">
		<Button variant="ghost" size="sm" disabled={draftCount === 0} onclick={reset}>Reset</Button>
		<Button size="sm" onclick={apply} class="bg-primary-500 hover:bg-primary-solid-hover">
			Apply
		</Button>
	</div>
{/snippet}

{#if isMobile.current}
	<Sheet.Root bind:open onOpenChange={handleOpenChange}>
		<Sheet.Trigger class={triggerClass}>
			{@render triggerContent()}
		</Sheet.Trigger>
		<!-- Full screen: header, scrolling body, Reset / Apply pinned at the bottom (thumb reach). -->
		<Sheet.Content side="bottom" class="h-dvh max-h-dvh gap-0 border-t-0 p-0">
			<Sheet.Header class="border-b border-border px-4 py-3">
				<Sheet.Title>Filters</Sheet.Title>
			</Sheet.Header>
			<div class="min-h-0 flex-1 overflow-y-auto">
				{@render showSection()}
				{@render lists(true)}
			</div>
			<div class="pb-[env(safe-area-inset-bottom)]">
				{@render footer()}
			</div>
		</Sheet.Content>
	</Sheet.Root>
{:else}
	<Popover.Root bind:open onOpenChange={handleOpenChange}>
		<Popover.Trigger class={triggerClass}>
			{@render triggerContent()}
		</Popover.Trigger>

		<!-- Capped to the room left below the trigger, so the footer (Apply) is always on screen;
		     only the body scrolls. "Show" across the top, then two columns: short lists left,
		     categories right. -->
		<Popover.Content
			align="end"
			collisionPadding={16}
			class="max-h-[min(40rem,var(--bits-popover-content-available-height))] w-xl gap-0 overflow-hidden p-0"
		>
			<div
				class="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto sm:grid-cols-2 sm:grid-rows-[auto_auto_1fr]"
			>
				{@render showSection()}
				{@render lists(false)}
			</div>
			{@render footer()}
		</Popover.Content>
	</Popover.Root>
{/if}

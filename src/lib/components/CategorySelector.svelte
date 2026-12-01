<script lang="ts">
	import { invalidate } from '$app/navigation';
	import * as Popover from '$lib/components/ui/popover';
	import { Badge } from '$lib/components/ui/badge';
	import AiMark from '$lib/components/ai/AiMark.svelte';
	import { cn } from '$lib/utils';
	import type { CategoryRow } from '$lib/types';

	interface Props {
		txId: string;
		category: string | null; // raw bank-file value
		categoryAI?: string | null; // AI guess
		categoryConfidence?: number | null; // AI's confidence in categoryAI (0–1)
		aiTagAttempted?: boolean; // AI has answered for this row (tagged or skipped)
		categoryOverride: string | null; // human decision
		categories: CategoryRow[];
	}
	let {
		txId,
		category,
		categoryAI = null,
		categoryConfidence = null,
		aiTagAttempted = false,
		categoryOverride,
		categories
	}: Props = $props();

	let open = $state(false);
	let pending = $state(false);
	let localOverride = $state(categoryOverride);

	const effective = $derived(localOverride ?? category ?? categoryAI);

	// Where the shown category comes from. Only an AI-sourced one gets the spark: the user's
	// choice and the bank file's own value are both "real" data, the AI guess is a suggestion.
	const aiSuggested = $derived(!localOverride && !category && !!categoryAI);
	// AI looked at this row but wasn't confident enough to assign anything.
	const aiUnsure = $derived(!effective && aiTagAttempted);
	const confidencePct = $derived(
		categoryConfidence != null ? Math.round(categoryConfidence * 100) : null
	);
	const hint = $derived(
		aiSuggested
			? `Suggested by AI${confidencePct != null ? ` · ${confidencePct}% confident` : ''} — click to confirm or change`
			: aiUnsure
				? 'AI wasn’t confident enough to pick a category — click to choose one'
				: undefined
	);

	const effectiveCat = $derived(categories.find((c) => c.name === effective) ?? null);

	// Build grouped list: parents with their children
	const grouped = $derived(
		categories
			.filter((c) => c.parentId === null)
			.map((p) => ({ ...p, children: categories.filter((c) => c.parentId === p.id) }))
	);

	async function select(name: string | null) {
		open = false;
		if (name === localOverride) return;
		pending = true;
		try {
			const res = await fetch(`/api/transactions/${txId}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ categoryOverride: name })
			});
			if (res.ok) {
				localOverride = name;
				// Keep the Untagged count / Auto-tag button in sync (layout load only — cheap).
				invalidate('app:untagged');
			}
		} finally {
			pending = false;
		}
	}
</script>

<Popover.Root bind:open>
	<Popover.Trigger
		class={cn(
			'group flex w-full cursor-pointer justify-start outline-none',
			'focus-visible:ring-1 focus-visible:ring-primary-400',
			pending && 'opacity-50'
		)}
		disabled={pending}
		title={hint}
	>
		{#if effective}
			<!-- Wrapper (not the truncating Badge) anchors the corner spark so it isn't clipped. -->
			<span class="relative inline-flex max-w-full min-w-0">
				{#if effectiveCat}
					<Badge
						class="max-w-full min-w-0 shrink truncate px-1 text-[10px] font-medium transition-opacity group-hover:opacity-70 md:px-2 md:text-[11px]"
						style="background-color: {effectiveCat.color}26; color: {effectiveCat.color}; border-color: {effectiveCat.color}40;"
					>
						{effective}
					</Badge>
				{:else}
					<Badge
						variant="secondary"
						class="max-w-full min-w-0 shrink truncate px-1 text-[10px] font-medium transition-opacity group-hover:opacity-70 md:px-2 md:text-[11px]"
					>
						{effective}
					</Badge>
				{/if}
				{#if aiSuggested}
					<AiMark size={9} halo class="pointer-events-none absolute -top-1 -right-1" />
					<span class="sr-only">(suggested by AI)</span>
				{/if}
			</span>
		{:else if aiUnsure}
			<span
				class="flex items-center gap-1 text-text-tertiary transition-colors group-hover:text-text-secondary"
			>
				—
				<AiMark size={9} variant="unsure" />
				<span class="sr-only">AI couldn’t pick a category</span>
			</span>
		{:else}
			<span class="text-text-tertiary transition-colors group-hover:text-text-secondary">—</span>
		{/if}
	</Popover.Trigger>

	<Popover.Content
		class="z-50 max-h-72 w-56 gap-1 overflow-y-auto rounded-lg border border-border bg-surface p-1 shadow-md"
		align="start"
		sideOffset={4}
	>
		<!-- AI provenance: explain the spark and offer a one-click confirm -->
		{#if aiSuggested && categoryAI}
			<div class="flex items-center gap-1.5 px-2.5 py-1 text-[11px] whitespace-nowrap text-text-secondary">
				<AiMark size={10} />
				<span class="min-w-0 flex-1 truncate">
					AI suggested{#if confidencePct != null}
						<span class="ml-1 font-mono text-text-tertiary tabular-nums">{confidencePct}%</span>{/if}
				</span>
				<button
					onclick={() => select(categoryAI)}
					class="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium text-primary-600 outline-none hover:bg-primary-50 focus-visible:ring-1 focus-visible:ring-primary-400"
				>
					Confirm
				</button>
			</div>
			<div class="-mx-1 my-1 h-px bg-border"></div>
		{:else if aiUnsure}
			<div class="flex items-center gap-1.5 px-2.5 py-1 text-[11px] whitespace-nowrap text-text-tertiary">
				<AiMark size={10} variant="unsure" />
				<span class="min-w-0 truncate">AI unsure — pick one</span>
			</div>
			<div class="-mx-1 my-1 h-px bg-border"></div>
		{/if}

		<!-- Clear option — only shown when there's something to clear -->
		{#if effective}
			<button
				onclick={() => select(null)}
				class="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-text-tertiary outline-none hover:bg-surface-sunken"
			>
				No category
			</button>
			<div class="-mx-1 my-1 h-px bg-border"></div>
		{/if}

		<!-- Category tree -->
		{#each grouped as parent}
			<button
				onclick={() => select(parent.name)}
				class={cn(
					'flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs outline-none hover:bg-surface-sunken',
					effective === parent.name ? 'font-medium text-text-primary' : 'text-text-secondary'
				)}
			>
				<span class="h-1.5 w-1.5 shrink-0 rounded-full" style="background-color: {parent.color}"
				></span>
				{parent.name}
			</button>
			{#each parent.children as child}
				<button
					onclick={() => select(child.name)}
					class={cn(
						'flex w-full items-center gap-2 rounded-md py-1.5 pr-2.5 pl-6 text-left text-xs outline-none hover:bg-surface-sunken',
						effective === child.name ? 'font-medium text-text-primary' : 'text-text-secondary'
					)}
				>
					<span class="h-1.5 w-1.5 shrink-0 rounded-full" style="background-color: {child.color}"
					></span>
					{child.name}
				</button>
			{/each}
		{/each}

		{#if grouped.length === 0}
			<p class="px-2.5 py-2 text-xs text-text-tertiary">No categories yet</p>
		{/if}
	</Popover.Content>
</Popover.Root>

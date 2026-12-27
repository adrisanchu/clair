<script lang="ts">
	import { Tags } from '@lucide/svelte';
	import { flip } from 'svelte/animate';
	import { dndzone, type DndEvent } from 'svelte-dnd-action';
	import { invalidateAll } from '$app/navigation';
	import { Button } from '$lib/components/ui/button';
	import CategoryRow from './CategoryRow.svelte';
	import CategoryFormSheet from './CategoryFormSheet.svelte';
	import KindMark from '$lib/components/KindMark.svelte';
	import {
		CATEGORY_KINDS,
		CATEGORY_KIND_GROUP_DESCRIPTIONS,
		effectiveKind,
		type CategoryKind
	} from '$lib/constants/categories';
	import type { CategoryRow as CategoryRowType, CategoryReorderItem } from '$lib/types';

	interface Props {
		categories: CategoryRowType[];
		isOwner: boolean;
	}

	let { categories, isOwner }: Props = $props();

	let addOpen = $state(false);
	const flipDurationMs = 150;

	// ─── Local, drag-mutable tree ──────────────────────────────────────────────
	// Seeded from the server `categories` prop; drops mutate these optimistically,
	// then we persist and re-sync via invalidateAll(). Never mutates category names,
	// so transaction labels (which link by name) are unaffected.
	//
	// Top-level categories are grouped by kind (Spending / Income / Investments), one drop
	// zone per group. Drags stay inside a group (each group's zones share a dnd `type`):
	// moving a category to another group means changing how it counts, which the Edit
	// sheet's "Counts as" does explicitly.

	type Roots = Record<CategoryKind, CategoryRowType[]>;

	function buildTree(source: CategoryRowType[]) {
		const parents = source.filter((c) => c.parentId === null);
		const roots: Roots = { expense: [], income: [], investment: [] };
		const map: Record<string, CategoryRowType[]> = {};
		for (const p of parents) {
			roots[effectiveKind(p)].push(p);
			map[p.id] = [];
		}
		for (const c of source) {
			if (c.parentId !== null && map[c.parentId]) map[c.parentId].push(c);
		}
		return { roots, map };
	}

	const seed = buildTree(categories);
	let rootsByKind = $state<Roots>(seed.roots);
	let childMap = $state<Record<string, CategoryRowType[]>>(seed.map);

	// Which groups show, from the server data (not the drag state), so a group can't vanish
	// mid-drag when its only category is picked up.
	const kinds = $derived(
		CATEGORY_KINDS.filter((k) =>
			categories.some((c) => c.parentId === null && effectiveKind(c) === k)
		)
	);
	const allRoots = () => CATEGORY_KINDS.flatMap((k) => rootsByKind[k]);

	// Re-sync whenever the server data changes (initial mount + after invalidateAll).
	// Not tracked during a drag because only rootItems/childMap change then, not `categories`.
	$effect(() => {
		resetFromServer();
	});

	function resetFromServer() {
		const { roots, map } = buildTree(categories);
		rootsByKind = roots;
		childMap = map;
	}

	// ─── Drag state ────────────────────────────────────────────────────────────
	// Constant per owner — never toggled mid-gesture. svelte-dnd-action only attaches
	// its mousedown listener while dragging is enabled, so toggling it on grab would
	// swallow the first click. The whole row is the drag target; the handle is decorative.
	const dragDisabled = $derived(!isOwner);
	let isDragging = $state(false);
	let draggedId = $state<string | null>(null);
	let hint = $state('');
	let hintTimer: ReturnType<typeof setTimeout> | undefined;

	// A parent with subcategories can't be nested (would create a 3rd level). While
	// one is being dragged we disable drops on every child zone so the drop falls
	// through to the root zone — turning an otherwise-rejected move into a clean reorder.
	// The group the dragged category belongs to: only its child zones can take the drop,
	// so only they get the dashed drop outline.
	const draggedGroup = $derived.by(() => {
		const c = draggedId ? categories.find((x) => x.id === draggedId) : undefined;
		const top = c?.parentId ? categories.find((x) => x.id === c.parentId) : c;
		return top ? effectiveKind(top) : null;
	});
	const draggedHasChildren = $derived(draggedId ? (childMap[draggedId]?.length ?? 0) > 0 : false);

	function showHint(msg: string) {
		hint = msg;
		clearTimeout(hintTimer);
		hintTimer = setTimeout(() => (hint = ''), 4000);
	}

	function syncDragState(e: CustomEvent<DndEvent<CategoryRowType>>) {
		isDragging = true;
		const { id } = e.detail.info;
		if (id) draggedId = id;
	}

	function finishDrag() {
		isDragging = false;
		draggedId = null;
		scheduleValidateAndPersist();
	}

	// ─── Zone handlers ─────────────────────────────────────────────────────────
	function considerRoot(kind: CategoryKind, e: CustomEvent<DndEvent<CategoryRowType>>) {
		rootsByKind[kind] = e.detail.items;
		syncDragState(e);
	}
	function finalizeRoot(kind: CategoryKind, e: CustomEvent<DndEvent<CategoryRowType>>) {
		rootsByKind[kind] = e.detail.items;
		finishDrag();
	}
	function considerChild(parentId: string, e: CustomEvent<DndEvent<CategoryRowType>>) {
		childMap[parentId] = e.detail.items;
		syncDragState(e);
	}
	function finalizeChild(parentId: string, e: CustomEvent<DndEvent<CategoryRowType>>) {
		childMap[parentId] = e.detail.items;
		finishDrag();
	}

	// ─── Persist ───────────────────────────────────────────────────────────────
	// A cross-zone move fires finalize on both source and target zones; coalesce
	// into a single validate + persist pass via a microtask.
	let persistScheduled = false;
	function scheduleValidateAndPersist() {
		if (persistScheduled) return;
		persistScheduled = true;
		queueMicrotask(() => {
			persistScheduled = false;
			validateAndPersist();
		});
	}

	function buildPayload(): CategoryReorderItem[] {
		// Groups in kind order, numbered globally: the stored order follows what's on screen.
		const out: CategoryReorderItem[] = [];
		allRoots().forEach((p, i) => {
			out.push({ id: p.id, parentId: null, sortOrder: i });
			(childMap[p.id] ?? []).forEach((c, j) => {
				out.push({ id: c.id, parentId: p.id, sortOrder: j });
			});
		});
		return out;
	}

	async function validateAndPersist() {
		// Illegal nesting: a category dropped one level deep that itself has children
		// would create a 3rd level. Block it, revert, and hint.
		for (const p of allRoots()) {
			for (const c of childMap[p.id] ?? []) {
				if ((childMap[c.id]?.length ?? 0) > 0) {
					showHint(`"${c.name}" has subcategories — move those out before nesting it.`);
					resetFromServer();
					return;
				}
			}
		}

		const res = await fetch('/api/settings/categories/reorder', {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ items: buildPayload() })
		});

		if (!res.ok) {
			showHint('Could not save the new order — reverted.');
			resetFromServer();
			return;
		}

		await invalidateAll();
	}

	const dropTargetClasses = ['rounded-lg', 'ring-1', 'ring-primary-500/30', 'bg-primary-500/5'];
</script>

<div class="space-y-1">
	{#if kinds.length === 0}
		<div
			class="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border py-12"
		>
			<Tags size={32} class="text-text-tertiary" />
			<div class="text-center">
				<p class="text-sm font-medium text-text-primary">No categories yet</p>
				<p class="mt-1 text-xs text-text-secondary">
					Add categories to organise your transactions.
				</p>
			</div>
			{#if isOwner}
				<Button size="sm" onclick={() => (addOpen = true)}>Add category</Button>
			{/if}
		</div>
	{:else}
		{#each kinds as kind (kind)}
			<section class="space-y-1.5 {kind === kinds[0] ? '' : 'pt-4'}">
				<div class="px-1">
					<h3
						class="flex items-center gap-1.5 text-xs font-semibold tracking-widest text-text-tertiary uppercase"
					>
						<KindMark {kind} size={12} withLabel showExpense />
						<span class="font-mono font-normal tabular-nums">{rootsByKind[kind].length}</span>
					</h3>
					<p class="mt-0.5 text-xs text-text-tertiary">{CATEGORY_KIND_GROUP_DESCRIPTIONS[kind]}</p>
				</div>
				<div class="rounded-xl border border-border bg-surface">
					<div
						use:dndzone={{
							items: rootsByKind[kind],
							dragDisabled,
							flipDurationMs,
							dropTargetStyle: {},
							dropTargetClasses,
							type: `categories-${kind}`
						}}
						onconsider={(e) => considerRoot(kind, e)}
						onfinalize={(e) => finalizeRoot(kind, e)}
					>
						{#each rootsByKind[kind] as parent, i (parent.id)}
							<div animate:flip={{ duration: flipDurationMs }}>
								{#if i > 0}
									<div class="mx-3 h-px bg-border"></div>
								{/if}
								<CategoryRow
									category={parent}
									{isOwner}
									isChild={false}
									childCount={(childMap[parent.id] ?? []).length}
								/>

								<!-- Nested child zone: accepts reordering + re-nesting into this parent.
								     Refuses foreign drops while a parent-with-children is dragged so the
								     drop falls through to the root zone (clean reorder, no 3rd level). -->
								<div
									class="ml-6 min-h-2 {isDragging && !draggedHasChildren && draggedGroup === kind
										? 'my-1 rounded-lg border border-dashed border-border/70'
										: ''}"
									use:dndzone={{
										items: childMap[parent.id] ?? [],
										dragDisabled,
										flipDurationMs,
										dropFromOthersDisabled: draggedHasChildren,
										dropTargetStyle: {},
										dropTargetClasses,
										type: `categories-${kind}`
									}}
									onconsider={(e) => considerChild(parent.id, e)}
									onfinalize={(e) => finalizeChild(parent.id, e)}
								>
									{#each childMap[parent.id] ?? [] as child (child.id)}
										<div animate:flip={{ duration: flipDurationMs }}>
											<CategoryRow
												category={child}
												{isOwner}
												isChild={true}
												parentKind={parent.kind}
											/>
										</div>
									{/each}
								</div>
							</div>
						{/each}
					</div>
				</div>
			</section>
		{/each}

		{#if hint}
			<p class="px-1 pt-1 text-xs text-danger-600">{hint}</p>
		{/if}

		{#if isOwner}
			<div class="flex flex-wrap items-center gap-x-4 gap-y-2 pt-2">
				<Button variant="outline" size="sm" onclick={() => (addOpen = true)}>Add category</Button>
				<p class="text-xs text-text-tertiary">
					Drag to reorder within a group. To move a category to another group, change “Counts as” in
					Edit.
				</p>
			</div>
		{/if}
	{/if}
</div>

<CategoryFormSheet bind:open={addOpen} mode="create" />

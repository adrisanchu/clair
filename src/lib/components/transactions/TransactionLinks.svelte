<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { format } from 'date-fns';
	import { Link2, Plus, Search, X } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import Amount from '$lib/components/Amount.svelte';
	import { Button } from '$lib/components/ui/button';
	import { Label } from '$lib/components/ui/label';
	import { cn } from '$lib/utils';
	import type { LinkType } from '$lib/constants/links.js';

	interface Props {
		txId: string;
		/** Signed amount of this transaction (decides which side it is). */
		amount: number;
		currency: string;
		/** Scroll this section into view once loaded (opened from a link badge). */
		focus?: boolean;
	}

	let { txId, amount, currency, focus = false }: Props = $props();
	let section = $state<HTMLElement | null>(null);

	interface LinkView {
		id: string;
		type: LinkType;
		direction: 'received' | 'given';
		amount: number | null;
		allocationEur: number;
		other: {
			id: string | null;
			accountingDate: string;
			description: string;
			amount: number;
			currency: string;
			accountName: string | null;
		};
	}
	interface Candidate {
		id: string;
		accountingDate: string;
		description: string;
		amount: number;
		currency: string;
		accountName: string;
		daysDiff: number;
	}

	let links = $state<LinkView[]>([]);
	let grossEur = $state(0);
	let netEurValue = $state(0);
	let loaded = $state(false);

	let picking = $state(false);
	let query = $state('');
	let candidates = $state<Candidate[]>([]);
	let selected = $state<Candidate | null>(null);
	let partAmount = $state('');
	let linkType = $state<LinkType>('reimburses');
	let busy = $state(false);

	const isInflow = $derived(amount > 0);

	async function load() {
		const res = await fetch(`/api/transactions/${txId}/links`);
		if (!res.ok) return;
		const body = await res.json();
		links = body.links;
		grossEur = body.grossEur;
		netEurValue = body.netEur;
		loaded = true;
	}

	$effect(() => {
		if (!focus || !loaded || !section) return;
		const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		section.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
	});

	$effect(() => {
		void txId;
		loaded = false;
		picking = false;
		selected = null;
		void load();
	});

	// Debounced candidate search while the picker is open.
	$effect(() => {
		if (!picking) return;
		const q = query;
		const id = txId;
		const timer = setTimeout(async () => {
			const res = await fetch(`/api/transactions/${id}/link-candidates?q=${encodeURIComponent(q)}`);
			if (res.ok && id === txId) candidates = (await res.json()).items;
		}, 200);
		return () => clearTimeout(timer);
	});

	// The inflow's amount caps the part given; it's this row or the chosen one.
	const inflowMax = $derived(isInflow ? amount : (selected?.amount ?? 0));
	const inflowCurrency = $derived(isInflow ? currency : (selected?.currency ?? currency));

	async function addLink() {
		if (!selected) return;
		busy = true;
		try {
			const res = await fetch(`/api/transactions/${txId}/links`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					otherId: selected.id,
					type: linkType,
					amount: partAmount.trim() === '' ? null : Number(partAmount.replace(',', '.'))
				})
			});
			if (!res.ok) throw new Error((await res.json().catch(() => null))?.message ?? res.statusText);
			const { leftoverEur } = await res.json();
			// Capped within the workspace's payback tolerance: say so, never adjust silently.
			toast.success(
				leftoverEur > 0
					? `Linked up to the expense's cost · ${leftoverEur.toFixed(2)} € stays on the payback`
					: 'Linked'
			);
			picking = false;
			selected = null;
			partAmount = '';
			query = '';
			await load();
			await invalidateAll();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : 'Could not link');
		} finally {
			busy = false;
		}
	}

	async function removeLink(id: string) {
		busy = true;
		const res = await fetch(`/api/transactions/${txId}/links/${id}`, { method: 'DELETE' });
		busy = false;
		if (!res.ok) {
			toast.error('Could not remove the link');
			return;
		}
		await load();
		await invalidateAll();
	}

	const directionText = (l: LinkView) =>
		l.direction === 'received'
			? l.type === 'refunds'
				? 'Refunded by'
				: 'Paid back by'
			: l.type === 'refunds'
				? 'Refunds'
				: 'Pays back';
</script>

{#if loaded}
	<div class="grid scroll-mt-4 gap-2" bind:this={section}>
		<div class="flex items-center justify-between">
			<Label>Links</Label>
			{#if !picking}
				<Button size="sm" variant="ghost" class="h-7 gap-1 px-2" onclick={() => (picking = true)}>
					<Plus size={13} />
					{isInflow ? 'Pays back an expense' : 'Paid back by…'}
				</Button>
			{/if}
		</div>

		{#if links.length === 0 && !picking}
			<p class="text-xs text-text-tertiary">
				{isInflow
					? 'If this money pays you back for something, link it to that expense.'
					: 'If someone paid you back for this, or the shop refunded it, link that money here.'}
			</p>
		{/if}

		{#each links as l (l.id)}
			<div class="flex items-start gap-2 rounded-lg border border-border px-3 py-2">
				<Link2 size={13} class="mt-0.5 shrink-0 text-text-tertiary" />
				<div class="min-w-0 flex-1">
					<p class="text-[11px] text-text-tertiary">
						{directionText(l)} · {format(new Date(l.other.accountingDate), 'd MMM yyyy')}
						{#if l.other.accountName}· {l.other.accountName}{/if}
					</p>
					<p class="truncate text-sm text-text-primary">{l.other.description}</p>
				</div>
				<div class="text-right">
					<Amount
						value={l.direction === 'received' ? l.allocationEur : -l.allocationEur}
						size="sm"
					/>
					{#if l.amount !== null}
						<p class="text-[10px] text-text-tertiary">part of the payment</p>
					{/if}
				</div>
				<button
					type="button"
					class="rounded p-0.5 text-text-tertiary hover:text-danger-600"
					aria-label="Remove link"
					disabled={busy}
					onclick={() => removeLink(l.id)}
				>
					<X size={14} />
				</button>
			</div>
		{/each}

		{#if links.length > 0}
			<div class="flex items-center justify-between rounded-lg bg-surface-sunken px-3 py-2 text-sm">
				<span class="text-text-secondary">
					{isInflow ? 'Left after paybacks' : 'What it really cost'}
				</span>
				<span class="flex items-center gap-2">
					<Amount value={grossEur} size="xs" colorize={false} struck />
					<Amount value={netEurValue} size="sm" />
				</span>
			</div>
		{/if}

		{#if picking}
			<div class="grid gap-2 rounded-lg border border-border p-3">
				{#if !selected}
					<div class="relative">
						<Search
							size={13}
							class="absolute top-1/2 left-2.5 -translate-y-1/2 text-text-tertiary"
						/>
						<input
							type="search"
							bind:value={query}
							placeholder="Search description or note"
							class="h-8 w-full rounded-md border border-input bg-transparent pr-2 pl-8 text-sm"
						/>
					</div>
					<div class="max-h-56 overflow-y-auto">
						{#each candidates as c (c.id)}
							<button
								type="button"
								onclick={() => (selected = c)}
								class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-surface-sunken"
							>
								<div class="min-w-0 flex-1">
									<p class="truncate text-sm text-text-primary">{c.description}</p>
									<p class="text-[11px] text-text-tertiary">
										{format(new Date(c.accountingDate), 'd MMM yyyy')} · {c.accountName}
									</p>
								</div>
								<Amount value={c.amount} currency={c.currency} size="sm" />
							</button>
						{:else}
							<p class="px-2 py-3 text-xs text-text-tertiary">
								Nothing within 90 days{query ? ' matches' : ''}.
							</p>
						{/each}
					</div>
				{:else}
					<div class="flex items-center gap-2">
						<p class="min-w-0 flex-1 truncate text-sm text-text-primary">{selected.description}</p>
						<Amount value={selected.amount} currency={selected.currency} size="sm" />
					</div>
					<div class="flex flex-wrap items-end gap-3">
						<label class="grid gap-1 text-xs text-text-secondary">
							Amount ({inflowCurrency})
							<input
								type="text"
								inputmode="decimal"
								bind:value={partAmount}
								placeholder={`All (${inflowMax})`}
								class="h-8 w-28 rounded-md border border-input bg-transparent px-2 text-right font-mono text-sm tabular-nums"
							/>
						</label>
						<div
							class="flex items-center gap-0.5 rounded-lg border border-border bg-surface-sunken p-0.5"
						>
							{#each [{ v: 'reimburses', label: 'Paid back' }, { v: 'refunds', label: 'Refund' }] as opt (opt.v)}
								<button
									type="button"
									onclick={() => (linkType = opt.v as LinkType)}
									class={cn(
										'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
										linkType === opt.v
											? 'bg-surface-selected text-text-primary shadow-sm'
											: 'text-text-tertiary hover:text-text-secondary'
									)}
								>
									{opt.label}
								</button>
							{/each}
						</div>
					</div>
					<p class="text-[11px] text-text-tertiary">
						Leave the amount empty when all of the incoming money is for this; a small difference
						(within the payback tolerance in Settings → Links) is fine. Use a part when one payment
						covers several expenses.
					</p>
				{/if}
				<div class="flex justify-end gap-2">
					<Button
						size="sm"
						variant="ghost"
						disabled={busy}
						onclick={() => (selected ? (selected = null) : (picking = false))}
					>
						{selected ? 'Back' : 'Cancel'}
					</Button>
					{#if selected}
						<Button size="sm" disabled={busy} onclick={addLink}>Link</Button>
					{/if}
				</div>
			</div>
		{/if}
	</div>
{/if}

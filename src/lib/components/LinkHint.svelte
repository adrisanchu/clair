<script lang="ts">
	import { format } from 'date-fns';
	import * as HoverCard from '$lib/components/ui/hover-card';
	import Amount from '$lib/components/Amount.svelte';
	import type { TxLinkSummary } from '$lib/server/db/queries';

	interface Props {
		txId: string;
		/** Signed bank amount of the row (decides expense vs payback wording). */
		amount: number;
		link: TxLinkSummary;
		/** Opens the transaction's details at its Links section. */
		onclick?: () => void;
		/** Called with the linked row ids while the badge is hovered, null when it isn't. */
		onhighlight?: (ids: string[] | null) => void;
	}
	let { txId, amount, link, onclick, onhighlight }: Props = $props();

	let isTouch = $state(false);
	$effect(() => {
		isTouch = window.matchMedia('(pointer: coarse)').matches;
	});

	const isExpense = $derived(amount < 0);
	const pct = $derived(Math.round(link.share * 100));
	const label = $derived(
		isExpense
			? `Paid back ${pct}% · counts ${link.netEur.toFixed(2)} € — open links`
			: `Pays back an expense (${pct}% used) — open links`
	);

	// The ring: a full circle is fully settled (the expense paid back, or the payback used up).
	const R = 8.25;
	const C = 2 * Math.PI * R;
	const dash = $derived(`${(C * link.share).toFixed(2)} ${C.toFixed(2)}`);

	// Partners are fetched when the card first opens (the table row only carries ids).
	interface Partner {
		id: string;
		direction: 'received' | 'given';
		allocationEur: number;
		other: { accountingDate: string; description: string; accountName: string | null };
	}
	let partners = $state<Partner[] | null>(null);
	let grossEur = $state<number | null>(null);
	async function loadPartners() {
		if (partners !== null) return;
		const res = await fetch(`/api/transactions/${txId}/links`);
		if (!res.ok) return;
		const body = await res.json();
		partners = body.links;
		grossEur = body.grossEur;
	}

	function handle(e: Event) {
		e.stopPropagation();
		onclick?.();
	}
	function onOpenChange(open: boolean) {
		if (open) void loadPartners();
	}

	const triggerClass =
		'relative inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none motion-reduce:hover:scale-100';
</script>

{#snippet badge()}
	<svg viewBox="0 0 20 20" class="absolute inset-0 size-5" aria-hidden="true">
		<circle cx="10" cy="10" r={R} class="fill-success-50 stroke-success-200" stroke-width="1.5" />
		<circle
			cx="10"
			cy="10"
			r={R}
			fill="none"
			class="stroke-success-600"
			stroke-width="1.5"
			stroke-linecap="round"
			stroke-dasharray={dash}
			transform="rotate(-90 10 10)"
		/>
	</svg>
	<svg
		viewBox="0 0 24 24"
		class="relative size-2.5 text-success-700"
		fill="none"
		stroke="currentColor"
		stroke-width="2.6"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
	>
		<path d="M9 17H7A5 5 0 0 1 7 7h2" />
		<path d="M15 7h2a5 5 0 1 1 0 10h-2" />
		<line x1="8" y1="12" x2="16" y2="12" />
	</svg>
{/snippet}

{#if isTouch}
	<!-- Touch: tap opens the details at Links; no hover card. -->
	<button type="button" class={triggerClass} aria-label={label} onclick={handle}>
		{@render badge()}
	</button>
{:else}
	<HoverCard.Root {onOpenChange}>
		<HoverCard.Trigger
			class={triggerClass}
			aria-label={label}
			onclick={handle}
			onmouseenter={() => onhighlight?.(link.linkedIds)}
			onmouseleave={() => onhighlight?.(null)}
			onfocus={() => onhighlight?.(link.linkedIds)}
			onblur={() => onhighlight?.(null)}
		>
			{@render badge()}
		</HoverCard.Trigger>
		<HoverCard.Content class="w-72 text-xs">
			<p class="text-[10px] font-semibold tracking-widest text-text-tertiary uppercase">
				{isExpense ? `Paid back · ${pct}%` : `Pays back · ${pct}% used`}
			</p>
			<div class="mt-2 grid gap-1.5">
				{#if partners === null}
					<p class="text-text-tertiary">Loading…</p>
				{:else}
					{#each partners as p (p.id)}
						<div
							class="flex items-center justify-between gap-3 rounded-md bg-surface-sunken px-2 py-1.5"
						>
							<div class="min-w-0">
								<p class="truncate text-text-primary">{p.other.description}</p>
								<p class="text-[10px] text-text-tertiary">
									{format(new Date(p.other.accountingDate), 'd MMM yyyy')}
									{#if p.other.accountName}· {p.other.accountName}{/if}
								</p>
							</div>
							<Amount
								value={p.direction === 'received' ? p.allocationEur : -p.allocationEur}
								size="xs"
							/>
						</div>
					{/each}
				{/if}
			</div>
			<div class="mt-2 flex items-baseline justify-between border-t border-border pt-2">
				<span class="text-text-secondary">
					{isExpense ? 'What it really cost' : 'Left after paying back'}
				</span>
				<span class="flex items-baseline gap-2">
					{#if grossEur !== null}
						<Amount value={grossEur} size="xs" colorize={false} struck />
					{/if}
					<Amount value={link.netEur} size="sm" />
				</span>
			</div>
			<p class="mt-2 text-[10px] text-primary-600">Click to open the links</p>
		</HoverCard.Content>
	</HoverCard.Root>
{/if}

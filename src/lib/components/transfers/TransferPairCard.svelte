<script lang="ts">
	import { ArrowRight, ArrowLeftRight } from '@lucide/svelte';
	import Amount from '$lib/components/Amount.svelte';
	import LegDate from './LegDate.svelte';
	import { PRIMARY_CURRENCY } from '$lib/currencies.js';
	import { cn } from '$lib/utils';
	import type { TransferPair, TxLeg } from '$lib/server/db/queries';

	interface Props {
		pair: TransferPair;
		/** When set, the whole card becomes a button (opens the pairing dialog). */
		onclick?: () => void;
	}
	let { pair, onclick }: Props = $props();

	// The foreign side drives the rate label (rate is stored foreign-per-EUR).
	const foreignCurrency = $derived(
		pair.out.currency !== PRIMARY_CURRENCY ? pair.out.currency : pair.in.currency
	);
	const rateLabel = $derived(
		pair.exchangeRate != null
			? new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 }).format(pair.exchangeRate)
			: null
	);

	const confidenceDot: Record<string, string> = {
		auto: 'bg-text-tertiary',
		confirmed: 'bg-success-500',
		manual: 'bg-primary-500'
	};
	const confidenceLabel: Record<string, string> = {
		auto: 'Auto-detected',
		confirmed: 'Confirmed',
		manual: 'Linked manually'
	};
</script>

{#snippet leg(l: TxLeg, direction: 'out' | 'in')}
	<!-- Sent leg hugs the left edge; received leg mirrors to the right so the pair reads
	     as a balanced "from → to" (rate centred between/under them). -->
	<div class={cn('min-w-0 flex-1', direction === 'in' && 'text-right')}>
		<!-- Account chip and date on their own rows -->
		<div class={cn('flex flex-col gap-1', direction === 'in' ? 'items-end' : 'items-start')}>
			{#if l.accountName}
				<span
					class="inline-flex max-w-full items-center truncate rounded border border-border bg-surface-sunken px-1.5 py-0.5 text-[10px] font-semibold tracking-wider text-text-secondary uppercase"
				>
					{l.accountName}
				</span>
			{/if}
			<span class="text-[11px] text-text-tertiary"><LegDate leg={l} /></span>
		</div>

		<!-- Never cut: the end of the text is often what tells two similar transfers apart. -->
		<p class="mt-2 text-sm font-medium wrap-anywhere text-text-primary">{l.description}</p>
		{#if l.notes}
			<p class="mt-0.5 line-clamp-2 text-[11px] wrap-anywhere text-text-tertiary" title={l.notes}>
				{l.notes}
			</p>
		{/if}

		<div class="mt-1">
			<Amount value={l.amount} currency={l.currency} size="md" showSign />
			{#if l.currency !== PRIMARY_CURRENCY && l.amountEur != null}
				<div class="text-[11px] text-text-tertiary">
					<Amount value={l.amountEur} currency={PRIMARY_CURRENCY} size="xs" colorize={false} />
				</div>
			{/if}
		</div>

		<p class="mt-1.5 text-[10px] font-semibold tracking-wider text-text-tertiary uppercase">
			{direction === 'out' ? 'Sent' : 'Received'}
		</p>
	</div>
{/snippet}

<svelte:element
	this={onclick ? 'button' : 'div'}
	{onclick}
	type={onclick ? 'button' : undefined}
	role={onclick ? 'button' : undefined}
	class={cn(
		'block w-full rounded-xl border border-border bg-surface p-4 text-left transition-colors md:p-5',
		onclick && 'cursor-pointer hover:border-border-strong hover:bg-surface-raised'
	)}
>
	<!--
		Mobile: the two legs sit side-by-side (flex-1 each) and the connector wraps to a
		full-width row centred underneath (order-last). Desktop (md): flex-nowrap puts them
		back in a single leg → connector → leg row. No custom CSS — flex-wrap + order only.
	-->
	<div class="flex flex-wrap items-start gap-x-3 gap-y-3 md:flex-nowrap md:gap-4">
		{@render leg(pair.out, 'out')}

		<!-- Connector: centred rate pill. On mobile it's a full-width row under both legs;
		     on desktop it sits between them (vertically centred) with a → arrow. -->
		<div
			class="order-last flex w-full shrink-0 items-center justify-center gap-2 md:order-none md:w-auto md:self-center"
		>
			<span class="h-px w-4 bg-border"></span>
			{#if pair.kind === 'conversion' && rateLabel}
				<div
					class="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface-raised px-2.5 py-1"
				>
					<span
						class={cn('size-1.5 rounded-full', confidenceDot[pair.confidence ?? 'auto'])}
						title={confidenceLabel[pair.confidence ?? 'auto']}
					></span>
					<span class="font-mono text-xs font-semibold text-text-primary tabular-nums">
						&times;{rateLabel}
					</span>
					<span class="text-[10px] font-medium text-text-tertiary">{foreignCurrency}/EUR</span>
				</div>
			{:else}
				<div
					class="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface-raised px-2.5 py-1 text-text-tertiary"
				>
					<ArrowLeftRight size={12} />
					<span class="text-[10px] font-semibold tracking-wider uppercase">Transfer</span>
				</div>
			{/if}
			<ArrowRight size={16} class="hidden shrink-0 text-text-tertiary md:block" />
			<span class="h-px w-4 bg-border"></span>
		</div>

		{@render leg(pair.in, 'in')}
	</div>
</svelte:element>

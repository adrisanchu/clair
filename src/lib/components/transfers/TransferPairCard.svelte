<script lang="ts">
	import { ArrowDown, ArrowRight, ArrowLeftRight } from '@lucide/svelte';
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
	     as a balanced "from → to". Stacked, each stops short of the far edge, which keeps the
	     top-left → bottom-right diagonal visible even with long names. -->
	<div
		class={cn(
			'w-[88%] min-w-0 @md:w-auto @md:flex-1',
			direction === 'in' && 'self-end text-right @md:self-auto'
		)}
	>
		<!-- Account chip and date on their own rows -->
		<div class={cn('flex flex-col gap-1', direction === 'in' ? 'items-end' : 'items-start')}>
			<div
				class={cn('flex max-w-full items-center gap-2', direction === 'in' && 'flex-row-reverse')}
			>
				{#if l.accountName}
					<span
						class="min-w-0 truncate rounded border border-border bg-surface-sunken px-1.5 py-0.5 text-[10px] font-semibold tracking-wider text-text-secondary uppercase"
					>
						{l.accountName}
					</span>
				{/if}
				<!-- Stacked: the role comes first. Side by side it closes the leg instead (below). -->
				<span
					class="shrink-0 text-[10px] font-semibold tracking-wider text-text-tertiary uppercase @md:hidden"
				>
					{direction === 'out' ? 'Sent' : 'Received'}
				</span>
			</div>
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

		<p
			class="mt-1.5 hidden text-[10px] font-semibold tracking-wider text-text-tertiary uppercase @md:block"
		>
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
		Narrow: sent on top, connector as a full-width divider, received at the bottom right.
		From @md: a single leg → connector → leg row. It depends on the card's own width, not the
		screen's, because the same card sits in the page and in the narrower dialog.
	-->
	<div class="@container">
		<div class="flex flex-col gap-4 @md:flex-row @md:items-start">
			{@render leg(pair.out, 'out')}

			<!-- Connector: centred rate pill between the legs, its arrow pointing at the received one. -->
			<div class="flex shrink-0 items-center gap-2 @md:self-center">
				<span class="h-px flex-1 bg-border @md:w-4 @md:flex-none"></span>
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
				<ArrowDown size={16} class="shrink-0 text-text-tertiary @md:hidden" />
				<ArrowRight size={16} class="hidden shrink-0 text-text-tertiary @md:block" />
				<span class="h-px flex-1 bg-border @md:w-4 @md:flex-none"></span>
			</div>

			{@render leg(pair.in, 'in')}
		</div>
	</div>
</svelte:element>

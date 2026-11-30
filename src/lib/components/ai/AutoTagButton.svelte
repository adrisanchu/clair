<script lang="ts">
	import { Sparkles, Check, AlertTriangle, RotateCw } from '@lucide/svelte';
	import { buttonVariants } from '$lib/components/ui/button';
	import { autoTagRun } from '$lib/ai/auto-tag-run.svelte';
	import { cn } from '$lib/utils';

	interface Props {
		/** Untagged rows in scope (all candidates, including ones the AI skipped before). */
		total: number;
	}
	let { total }: Props = $props();

	// How long the "✓ 128 tagged" result stays on the pill after a run ends.
	const RESULT_MS = 5000;

	const run = autoTagRun;

	// Show the result once, right after a run — not again when navigating back later.
	let showResult = $state(false);
	$effect(() => {
		const finishedAt = run.finishedAt;
		if (!finishedAt || run.status === 'error') {
			showResult = false;
			return;
		}
		const remaining = RESULT_MS - (Date.now() - finishedAt);
		showResult = remaining > 0;
		if (remaining <= 0) return;
		const timer = setTimeout(() => (showResult = false), remaining);
		return () => clearTimeout(timer);
	});

	const view = $derived(
		run.status === 'running'
			? run.cancelling
				? 'stopping'
				: 'running'
			: run.status === 'error'
				? 'error'
				: showResult
					? 'result'
					: total > 0
						? 'idle'
						: 'hidden'
	);

	const errorLabel = $derived(
		run.error === 'unreachable'
			? 'AI unreachable'
			: run.error === 'unconfigured'
				? 'AI not configured'
				: 'Tagging failed'
	);

	function onclick() {
		if (view === 'running') run.cancel();
		else if (view === 'error') run.retry(total);
		else if (view === 'idle') run.start({ total, includeAttempted: true });
	}

	const pct = $derived(`${Math.round(run.progress * 100)}%`);
</script>

{#if view !== 'hidden'}
	<button
		type="button"
		{onclick}
		disabled={view === 'stopping' || view === 'result'}
		aria-label={view === 'running'
			? `Auto-tagging ${run.processed} of ${run.total} transactions — click to stop`
			: view === 'idle'
				? `Auto-tag ${total} untagged transactions with AI`
				: undefined}
		title={view === 'idle'
			? 'Suggest categories with AI for transactions that have none. You can change any of them later.'
			: view === 'running'
				? 'Stop after the current batch'
				: view === 'error'
					? 'Nothing was changed for the remaining transactions. Click to try again.'
					: undefined}
		class={cn(
			buttonVariants({ variant: 'outline', size: 'sm' }),
			'group relative gap-1.5 overflow-hidden rounded-full disabled:opacity-100',
			view === 'result' && 'border-success-100 bg-success-50 text-success-700',
			view === 'error' &&
				'border-warning-200 bg-warning-50 text-warning-700 hover:bg-warning-100'
		)}
	>
		{#if view === 'result'}
			<Check size={14} class="text-success-600" />
			{#if run.status === 'cancelled'}
				Stopped · <span class="font-mono tabular-nums">{run.tagged}</span> tagged
			{:else}
				<span class="font-mono tabular-nums">{run.tagged}</span> tagged
				{#if run.skipped > 0}
					<span class="text-success-600/80">
						· <span class="font-mono tabular-nums">{run.skipped}</span> unclear
					</span>
				{/if}
			{/if}
		{:else if view === 'error'}
			<AlertTriangle size={14} class="text-warning-600" />
			{errorLabel}
			<span class="flex items-center gap-1 font-medium">
				· <RotateCw size={12} /> Retry
			</span>
		{:else}
			<Sparkles
				size={14}
				class={cn('text-primary-500', view !== 'idle' && 'motion-safe:animate-pulse')}
			/>
			{#if view === 'idle'}
				Auto-tag
				<span
					class="rounded-full bg-surface-sunken px-1.5 font-mono text-[10px] text-text-secondary tabular-nums"
				>
					{total}
				</span>
			{:else if view === 'stopping'}
				<span class="text-text-secondary">Stopping…</span>
			{:else}
				<span aria-live="polite" class="font-mono tabular-nums group-hover:hidden">
					{run.processed}/{run.total}
				</span>
				<span class="hidden text-text-secondary group-hover:inline">Stop</span>
			{/if}

			{#if view === 'running' || view === 'stopping'}
				<!-- 2px progress line along the pill's bottom edge -->
				<span class="absolute inset-x-0 bottom-0 h-0.5 bg-primary-100" aria-hidden="true">
					<span
						class="block h-full bg-primary-500 transition-[width] duration-300 ease-out"
						style:width={pct}
					></span>
				</span>
			{/if}
		{/if}
	</button>
{/if}

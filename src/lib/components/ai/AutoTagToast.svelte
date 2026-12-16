<!--
	The single auto-tag toast (id 'auto-tag'). It changes in place, driven by `autoTagRun`:
	  idle      → offer   "N transactions need a category"   [Not now] [✦ Auto-tag]
	  running   → progress  mono counter + segmented bar        [Stop]
	  done      → result    "N tagged" (+ "M unclear")          [Review →]  — closes itself
	  cancelled → result    "Stopped — N tagged"
	  error     → error     reassuring copy                     [Retry]
	Rendered by svelte-sonner as an unstyled custom toast — this file owns all of the look.
-->
<script lang="ts">
	import { Check, AlertTriangle, X, ArrowRight } from '@lucide/svelte';
	import AiMark from '$lib/components/ai/AiMark.svelte';
	import { Button } from '$lib/components/ui/button';
	import { autoTagRun } from '$lib/ai/auto-tag-run.svelte';
	import {
		AUTO_TAG_MAX_SEGMENTS,
		AUTO_TAG_RESULT_TOAST_MS,
		TAG_BATCH_SIZE
	} from '$lib/constants/ai';
	import { cn } from '$lib/utils';

	interface Props {
		/** Untagged rows the AI has never seen — what the offer proposes to tag. */
		offerCount: number;
		/** "Not now" on the offer (remembers the dismissal). */
		onnotnow: () => void;
		/** The toast closed for any reason (after notnow / result / error close). */
		onclosed: () => void;
		/** Injected by svelte-sonner when it renders the toast. */
		closeToast?: () => void;
	}
	let { offerCount, onnotnow, onclosed, closeToast }: Props = $props();

	const run = autoTagRun;

	const view = $derived(
		run.status === 'running'
			? 'progress'
			: run.status === 'done' || run.status === 'cancelled'
				? 'result'
				: run.status === 'error'
					? 'error'
					: 'offer'
	);

	function close() {
		// Closing an error / stopped run is a "not now" for what's still untagged — otherwise
		// the offer would reappear the moment the run resets to idle.
		if (run.status === 'error' || run.status === 'cancelled') onnotnow();
		if (run.status !== 'running') run.reset();
		onclosed();
		closeToast?.();
	}

	function notNow() {
		onnotnow();
		onclosed();
		closeToast?.();
	}

	// ── Segmented progress: one pill per batch while it's readable, else a continuous bar ──
	const batches = $derived(Math.max(1, Math.ceil(run.total / TAG_BATCH_SIZE)));
	const segmented = $derived(batches <= AUTO_TAG_MAX_SEGMENTS);
	const batchesDone = $derived(Math.floor(run.processed / TAG_BATCH_SIZE));

	const remaining = $derived(Math.max(run.total - run.processed, 0));

	// ── Result auto-close (paused while hovered) ──
	let hovered = $state(false);
	$effect(() => {
		if (view !== 'result' || hovered) return;
		const timer = setTimeout(close, AUTO_TAG_RESULT_TOAST_MS);
		return () => clearTimeout(timer);
	});
</script>

<div
	role="status"
	aria-live="polite"
	onmouseenter={() => (hovered = true)}
	onmouseleave={() => (hovered = false)}
	class="pointer-events-auto flex w-full gap-3 rounded-xl border border-border bg-surface p-4 font-sans text-text-primary shadow-sm"
>
	<!-- Icon tile -->
	<div
		class={cn(
			'flex size-8 shrink-0 items-center justify-center rounded-lg',
			view === 'result'
				? 'bg-success-50 text-success-600'
				: view === 'error'
					? 'bg-warning-50 text-warning-600'
					: 'bg-primary-50'
		)}
	>
		{#if view === 'result'}
			<Check size={16} />
		{:else if view === 'error'}
			<AlertTriangle size={16} />
		{:else}
			<AiMark size={14} class={view === 'progress' ? 'motion-safe:animate-pulse' : ''} />
		{/if}
	</div>

	<div class="min-w-0 flex-1">
		{#if view === 'offer'}
			<p class="text-sm font-medium">
				<span class="font-mono tabular-nums">{offerCount}</span>
				{offerCount === 1 ? 'transaction needs' : 'transactions need'} a category
			</p>
			<p class="mt-0.5 text-sm text-text-secondary">
				Clair can suggest them with AI. You can change any of them later.
			</p>
			<div class="mt-3 flex justify-end gap-2">
				<Button variant="ghost" size="sm" onclick={notNow} class="text-text-secondary">
					Not now
				</Button>
				<Button
					size="sm"
					onclick={() => run.start({ total: offerCount, includeAttempted: false })}
					class="gap-1.5 rounded-full bg-primary-500 text-white hover:bg-primary-solid-hover"
				>
					<AiMark size={10} class="text-white" />
					Auto-tag
				</Button>
			</div>
		{:else if view === 'progress'}
			<div class="flex items-baseline justify-between gap-3">
				<p class="text-sm font-medium">
					{run.cancelling ? 'Stopping…' : 'Tagging transactions…'}
				</p>
				<p class="font-mono text-xs text-text-secondary tabular-nums">
					{run.processed}/{run.total}
				</p>
			</div>
			<div class="mt-2 flex gap-1" aria-hidden="true">
				{#if segmented}
					{#each { length: batches } as _, i (i)}
						<span
							class={cn(
								'h-1 flex-1 rounded-full transition-colors duration-300 motion-reduce:transition-none',
								i < batchesDone ? 'bg-primary-500' : 'bg-border'
							)}
						></span>
					{/each}
				{:else}
					<span class="h-1 flex-1 overflow-hidden rounded-full bg-border">
						<span
							class="block h-full rounded-full bg-primary-500 transition-[width] duration-300 ease-out motion-reduce:transition-none"
							style:width="{Math.round(run.progress * 100)}%"
						></span>
					</span>
				{/if}
			</div>
			<div class="mt-2 flex items-center justify-between gap-3">
				<p class="text-xs text-text-secondary">
					<span class="font-mono tabular-nums">{run.tagged}</span> tagged so far
				</p>
				<Button
					variant="ghost"
					size="sm"
					disabled={run.cancelling}
					onclick={() => run.cancel()}
					class="h-7 text-text-secondary"
				>
					Stop
				</Button>
			</div>
		{:else if view === 'result'}
			<div class="flex items-start justify-between gap-3">
				<p class="text-sm font-medium">
					{#if run.status === 'cancelled'}
						Stopped — <span class="font-mono tabular-nums">{run.tagged}</span> tagged
					{:else}
						<span class="font-mono tabular-nums">{run.tagged}</span>
						{run.tagged === 1 ? 'transaction' : 'transactions'} tagged
					{/if}
				</p>
				<button
					onclick={close}
					aria-label="Close"
					class="-mt-0.5 -mr-1 rounded-md p-0.5 text-text-tertiary outline-none hover:text-text-secondary focus-visible:ring-1 focus-visible:ring-primary-400"
				>
					<X size={14} />
				</button>
			</div>
			{#if run.skipped > 0}
				<p class="mt-0.5 text-sm text-text-secondary">
					<span class="font-mono tabular-nums">{run.skipped}</span>
					{run.skipped === 1 ? 'wasn’t' : 'weren’t'} clear enough — {run.skipped === 1
						? 'it’s'
						: 'they’re'} waiting for you.
				</p>
			{/if}
			<div class="mt-3 flex justify-end">
				<Button
					variant="ghost"
					size="sm"
					href={run.skipped > 0 ? '/transactions?filter=untagged' : '/transactions'}
					onclick={close}
					class="gap-1 text-primary-600 hover:bg-primary-50 hover:text-primary-700"
				>
					Review <ArrowRight size={14} />
				</Button>
			</div>
		{:else}
			<div class="flex items-start justify-between gap-3">
				<p class="text-sm font-medium">
					{run.error === 'unreachable'
						? 'AI is unreachable right now'
						: run.error === 'unconfigured'
							? 'AI tagging isn’t configured'
							: 'Couldn’t reach Clair'}
				</p>
				<button
					onclick={close}
					aria-label="Close"
					class="-mt-0.5 -mr-1 rounded-md p-0.5 text-text-tertiary outline-none hover:text-text-secondary focus-visible:ring-1 focus-visible:ring-primary-400"
				>
					<X size={14} />
				</button>
			</div>
			<p class="mt-0.5 text-sm text-text-secondary">
				{#if run.tagged > 0}
					<span class="font-mono tabular-nums">{run.tagged}</span> were tagged before it stopped.
				{/if}
				Nothing was changed for the remaining
				<span class="font-mono tabular-nums">{remaining}</span>. Try again later.
			</p>
			{#if run.error !== 'unconfigured'}
				<div class="mt-3 flex justify-end">
					<Button
						variant="ghost"
						size="sm"
						onclick={() => run.retry(remaining)}
						class="text-primary-600 hover:bg-primary-50 hover:text-primary-700"
					>
						Retry
					</Button>
				</div>
			{/if}
		{/if}
	</div>
</div>

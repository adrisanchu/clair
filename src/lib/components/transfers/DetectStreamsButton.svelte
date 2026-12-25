<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { Repeat, Check, AlertTriangle } from '@lucide/svelte';
	import { buttonVariants } from '$lib/components/ui/button';
	import { cn } from '$lib/utils';

	// How long the result stays on the pill after a run.
	const RESULT_MS = 5000;

	let status = $state<'idle' | 'running' | 'result' | 'error'>('idle');
	let pending = $state(0);

	async function run() {
		if (status === 'running') return;
		status = 'running';
		try {
			const res = await fetch('/api/recurring-streams/detect', { method: 'POST' });
			if (!res.ok) throw new Error(res.statusText);
			pending = (await res.json()).pending;
			await invalidateAll();
			status = 'result';
			setTimeout(() => {
				if (status === 'result') status = 'idle';
			}, RESULT_MS);
		} catch {
			status = 'error';
		}
	}
</script>

<button
	type="button"
	onclick={run}
	disabled={status === 'running'}
	title="Look through all your transactions for money that arrives regularly from the same payer (a payslip, a monthly contribution) and suggest how to count it."
	class={cn(
		buttonVariants({ variant: 'outline', size: 'sm' }),
		'gap-1.5 rounded-full disabled:opacity-100',
		status === 'result' && 'border-success-100 bg-success-50 text-success-700',
		status === 'error' && 'border-warning-200 bg-warning-50 text-warning-700 hover:bg-warning-100'
	)}
>
	{#if status === 'result'}
		<Check size={14} class="text-success-600" />
		{#if pending > 0}
			<span class="font-mono tabular-nums">{pending}</span> to review
		{:else}
			None found
		{/if}
	{:else if status === 'error'}
		<AlertTriangle size={14} class="text-warning-600" />
		Detection failed · Retry
	{:else}
		<Repeat
			size={14}
			class={cn('text-primary-500', status === 'running' && 'motion-safe:animate-pulse')}
		/>
		{status === 'running' ? 'Looking…' : 'Find recurring payments'}
	{/if}
</button>

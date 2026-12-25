<script lang="ts">
	import { Repeat } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import Amount from '$lib/components/Amount.svelte';
	import { Button } from '$lib/components/ui/button';

	interface Stream {
		id: string;
		accountName: string;
		label: string;
		kind: 'income' | 'transfer' | null;
		cadence: string;
		occurrences: number;
		medianAmount: number;
		currency: string;
		dayOfMonth: number | null;
	}

	interface Props {
		stream: Stream;
		incomeCategories: string[];
		ondecided: () => void;
	}

	let { stream, incomeCategories, ondecided }: Props = $props();

	let categoryLabel = $derived(
		incomeCategories.find((c) => /salary|salario|n[oó]mina|payslip/i.test(c)) ??
			incomeCategories[0] ??
			''
	);
	let busy = $state(false);

	const cadenceText = $derived(
		stream.cadence === 'monthly' && stream.dayOfMonth
			? `Monthly, around day ${stream.dayOfMonth}`
			: stream.cadence === 'biweekly'
				? 'Every two weeks'
				: stream.cadence === 'weekly'
					? 'Weekly'
					: 'Monthly'
	);

	async function decide(decision: 'income' | 'transfer' | 'reject') {
		busy = true;
		try {
			const res = await fetch(`/api/recurring-streams/${stream.id}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(decision === 'income' ? { decision, categoryLabel } : { decision })
			});
			if (!res.ok) throw new Error((await res.json().catch(() => null))?.message ?? res.statusText);
			const { applied } = await res.json();
			toast.success(
				decision === 'income'
					? `${applied} payments counted as income`
					: decision === 'transfer'
						? `${applied} payments kept as transfers`
						: 'Dismissed'
			);
			ondecided();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : 'Could not save');
		} finally {
			busy = false;
		}
	}
</script>

<div class="rounded-xl border border-border bg-surface p-4">
	<div class="flex flex-wrap items-start justify-between gap-3">
		<div class="min-w-0">
			<div class="flex items-center gap-1.5 text-[11px] text-text-tertiary">
				<Repeat size={12} />
				<span>{stream.accountName}</span>
				<span>·</span>
				<span>{cadenceText}</span>
				<span>·</span>
				<span>{stream.occurrences} payments</span>
			</div>
			<p class="mt-1 truncate text-sm font-medium text-text-primary">{stream.label}</p>
			{#if stream.kind}
				<p class="mt-0.5 text-[11px] text-text-tertiary">
					Looks like {stream.kind === 'income'
						? 'income'
						: 'money from your own or a member’s account'}
				</p>
			{/if}
		</div>
		<Amount value={stream.medianAmount} currency={stream.currency} size="sm" />
	</div>

	<div class="mt-3 flex flex-wrap items-center gap-2">
		{#if incomeCategories.length > 0}
			<select
				aria-label="Income category"
				bind:value={categoryLabel}
				disabled={busy}
				class="h-8 rounded-md border border-input bg-transparent px-2 text-xs shadow-xs focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50"
			>
				{#each incomeCategories as c (c)}
					<option value={c}>{c}</option>
				{/each}
			</select>
			<Button size="sm" disabled={busy || !categoryLabel} onclick={() => decide('income')}>
				It's income
			</Button>
		{:else}
			<span class="text-xs text-text-tertiary">Add an income category to file it as income.</span>
		{/if}
		<Button size="sm" variant="outline" disabled={busy} onclick={() => decide('transfer')}>
			It's a transfer
		</Button>
		<Button size="sm" variant="ghost" disabled={busy} onclick={() => decide('reject')}>
			Dismiss
		</Button>
	</div>
</div>

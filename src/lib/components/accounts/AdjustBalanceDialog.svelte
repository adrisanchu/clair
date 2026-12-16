<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import * as Dialog from '$lib/components/ui/dialog';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';

	interface Props {
		accountId: string;
		accountName: string;
		currency: string;
		currentBalance: number;
		onclose: () => void;
	}

	let { accountId, accountName, currency, currentBalance, onclose }: Props = $props();

	type Mode = 'current' | 'opening';

	let open = $state(true);
	let mode = $state<Mode>('current');
	let amountInput = $state(currentBalance.toFixed(2));
	let asOf = $state(''); // yyyy-MM-dd; empty → right now
	let submitting = $state(false);
	let err = $state<string | null>(null);

	const parsed = $derived.by(() => {
		const n = parseFloat(amountInput.trim().replace(',', '.'));
		return Number.isFinite(n) ? n : null;
	});

	function setMode(next: Mode) {
		mode = next;
		err = null;
		// Pre-fill with the figure that applies to the chosen mode; the user overrides it.
		amountInput = next === 'current' ? currentBalance.toFixed(2) : '';
	}

	async function submit() {
		if (parsed === null) {
			err = 'Enter a valid amount.';
			return;
		}
		submitting = true;
		err = null;
		try {
			const res = await fetch(`/api/accounts/${accountId}/balance`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					mode,
					amount: parsed,
					...(mode === 'current' && asOf ? { asOf } : {})
				})
			});
			if (!res.ok) {
				const body = await res.json().catch(() => null);
				throw new Error(body?.message ?? 'Could not update the balance');
			}
			open = false;
			await invalidateAll();
			onclose();
		} catch (e) {
			err = e instanceof Error ? e.message : 'Could not update the balance';
		} finally {
			submitting = false;
		}
	}

	function handleOpenChange(next: boolean) {
		if (!next) onclose();
	}
</script>

<Dialog.Root bind:open onOpenChange={handleOpenChange}>
	<Dialog.Content>
		<Dialog.Header>
			<Dialog.Title>Adjust balance — {accountName}</Dialog.Title>
			<Dialog.Description>
				Set what the bank says the account holds. Clair recalculates the opening balance so the
				total matches, and later transactions still apply on top.
			</Dialog.Description>
		</Dialog.Header>

		<div class="mb-4 flex gap-1 rounded-lg bg-surface-sunken p-1 text-sm">
			<button
				type="button"
				class="flex-1 rounded-md px-3 py-1.5 {mode === 'current'
					? 'bg-surface-selected font-semibold text-text-primary shadow-sm'
					: 'text-text-secondary'}"
				onclick={() => setMode('current')}
			>
				Current balance
			</button>
			<button
				type="button"
				class="flex-1 rounded-md px-3 py-1.5 {mode === 'opening'
					? 'bg-surface-selected font-semibold text-text-primary shadow-sm'
					: 'text-text-secondary'}"
				onclick={() => setMode('opening')}
			>
				Opening balance
			</button>
		</div>

		<div class="space-y-3">
			<label class="block">
				<span class="mb-1 block text-xs font-semibold tracking-wider text-text-tertiary uppercase">
					{mode === 'current' ? 'Balance' : 'Opening balance'} ({currency})
				</span>
				<Input
					type="text"
					inputmode="decimal"
					class="font-mono text-lg font-bold tabular-nums"
					bind:value={amountInput}
				/>
			</label>

			{#if mode === 'current'}
				<label class="block">
					<span
						class="mb-1 block text-xs font-semibold tracking-wider text-text-tertiary uppercase"
					>
						As of (optional)
					</span>
					<Input type="date" bind:value={asOf} />
					<span class="mt-1 block text-xs text-text-tertiary">
						Leave empty if this is the balance right now.
					</span>
				</label>
			{:else}
				<p class="text-xs text-text-tertiary">
					Use this only if you know the balance before the account's first transaction.
				</p>
			{/if}

			{#if err}
				<p class="text-sm text-danger-600">{err}</p>
			{/if}
		</div>

		<Dialog.Footer>
			<Button variant="outline" onclick={() => (open = false)} disabled={submitting}>Cancel</Button>
			<Button onclick={submit} disabled={submitting || parsed === null}>
				{submitting ? 'Saving…' : 'Save balance'}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

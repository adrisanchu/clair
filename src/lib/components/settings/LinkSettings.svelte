<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import { Button } from '$lib/components/ui/button';
	import { Label } from '$lib/components/ui/label';
	import { MAX_LINK_TOLERANCE_EUR } from '$lib/constants/links.js';

	interface Props {
		linkToleranceEur: number;
		isOwner: boolean;
	}

	let { linkToleranceEur, isOwner }: Props = $props();

	let value = $state('');
	let saving = $state(false);
	$effect(() => {
		value = String(linkToleranceEur);
	});

	const parsed = $derived(Number(value.replace(',', '.')));
	const valid = $derived(
		value.trim() !== '' &&
			Number.isFinite(parsed) &&
			parsed >= 0 &&
			parsed <= MAX_LINK_TOLERANCE_EUR
	);
	const dirty = $derived(valid && parsed !== linkToleranceEur);

	async function save() {
		saving = true;
		try {
			const res = await fetch('/api/settings/workspace', {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ linkToleranceEur: parsed })
			});
			if (!res.ok) throw new Error((await res.json().catch(() => null))?.message ?? res.statusText);
			toast.success('Saved');
			await invalidateAll();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : 'Could not save');
		} finally {
			saving = false;
		}
	}
</script>

<div class="grid max-w-xl gap-2">
	<Label for="link-tolerance">Payback tolerance</Label>
	<div class="flex items-center gap-2">
		<input
			id="link-tolerance"
			type="text"
			inputmode="decimal"
			bind:value
			disabled={!isOwner || saving}
			class="h-9 w-28 rounded-md border border-input bg-transparent px-3 text-right font-mono text-sm tabular-nums disabled:opacity-50"
		/>
		<span class="text-sm text-text-secondary">€</span>
		{#if isOwner}
			<Button size="sm" disabled={!dirty || saving} onclick={save}>Save</Button>
		{/if}
	</div>
	<p class="text-xs text-text-tertiary">
		When you link a payback that is a little larger than what's left of the expense — a friend
		rounding 66,99 € up to 67 € — Clair links up to the expense's cost and keeps the difference on
		the payback, as long as it's within this amount. Larger differences are refused: type the part
		that's for that expense instead. 0 turns this off.
	</p>
	{#if !valid}
		<p class="text-xs text-danger-600">Enter an amount between 0 and {MAX_LINK_TOLERANCE_EUR} €.</p>
	{/if}
	{#if !isOwner}
		<p class="text-xs text-text-tertiary">Only the workspace owner can change it.</p>
	{/if}
</div>

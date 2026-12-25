<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import { Button } from '$lib/components/ui/button';
	import { Label } from '$lib/components/ui/label';
	import { cn } from '$lib/utils';
	import { validateShares } from '$lib/shares.js';

	interface Props {
		txId: string;
		currentUserId?: string;
	}

	let { txId, currentUserId }: Props = $props();

	interface Member {
		userId: string;
		name: string;
		share: number | null;
	}

	let members = $state<Member[]>([]);
	let overrides = $state<{ userId: string; share: number }[]>([]);
	let editable = $state(false);
	let loaded = $state(false);

	// 'account' = the account's split; a userId = only that member; 'custom' = percentages.
	let mode = $state<string>('account');
	let percents = $state<Record<string, number>>({});
	let saving = $state(false);

	const nameOf = (m: Member) => (m.userId === currentUserId ? 'You' : m.name);
	const accountPct = (m: Member) => Math.round((m.share ?? 1 / members.length) * 1000) / 10;

	function seed() {
		if (overrides.length === 0) mode = 'account';
		else if (overrides.length === 1 && overrides[0].share === 1) mode = overrides[0].userId;
		else mode = 'custom';
		percents = Object.fromEntries(
			members.map((m) => [
				m.userId,
				overrides.length > 0
					? Math.round((overrides.find((o) => o.userId === m.userId)?.share ?? 0) * 1000) / 10
					: accountPct(m)
			])
		);
	}

	$effect(() => {
		const id = txId;
		loaded = false;
		fetch(`/api/transactions/${id}/shares`)
			.then((r) => (r.ok ? r.json() : null))
			.then((body) => {
				if (!body || id !== txId) return;
				members = body.members;
				overrides = body.overrides;
				editable = body.editable;
				seed();
				loaded = true;
			});
	});

	const draft = $derived(
		mode === 'account'
			? []
			: mode === 'custom'
				? members.map((m) => ({ userId: m.userId, share: (percents[m.userId] ?? 0) / 100 }))
				: [{ userId: mode, share: 1 }]
	);
	const problem = $derived(
		draft.length === 0 ? null : validateShares(draft, { allowEqual: false })
	);
	const dirty = $derived(
		JSON.stringify(draft.filter((d) => d.share > 0)) !==
			JSON.stringify(
				members
					.map((m) => ({
						userId: m.userId,
						share: overrides.find((o) => o.userId === m.userId)?.share ?? 0
					}))
					.filter((d) => d.share > 0)
			)
	);

	async function save() {
		saving = true;
		try {
			const res = await fetch(`/api/transactions/${txId}/shares`, {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ shares: draft })
			});
			if (!res.ok) throw new Error((await res.json().catch(() => null))?.message ?? res.statusText);
			overrides = draft.filter((d) => d.share > 0);
			toast.success('Saved who this is for');
			await invalidateAll();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : 'Could not save');
		} finally {
			saving = false;
		}
	}

	const pill = (active: boolean) =>
		cn(
			'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
			active
				? 'bg-surface-selected text-text-primary shadow-sm'
				: 'text-text-tertiary hover:text-text-secondary'
		);
</script>

<!-- Only on joint accounts: with a single member there is nobody to split with. -->
{#if loaded && members.length > 1 && editable}
	<div class="grid gap-1.5">
		<Label>Who is this for</Label>
		<div
			class="flex flex-wrap items-center gap-0.5 rounded-lg border border-border bg-surface-sunken p-0.5"
		>
			<button type="button" class={pill(mode === 'account')} onclick={() => (mode = 'account')}>
				Account split
			</button>
			{#each members as m (m.userId)}
				<button type="button" class={pill(mode === m.userId)} onclick={() => (mode = m.userId)}>
					Only {nameOf(m)}
				</button>
			{/each}
			<button type="button" class={pill(mode === 'custom')} onclick={() => (mode = 'custom')}>
				Custom
			</button>
		</div>
		{#if mode === 'account'}
			<p class="text-xs text-text-tertiary">
				{members.map((m) => `${nameOf(m)} ${accountPct(m)}%`).join(' · ')}, as set on the account.
			</p>
		{:else if mode === 'custom'}
			<div class="flex flex-wrap gap-3">
				{#each members as m (m.userId)}
					<label class="flex items-center gap-1.5 text-xs text-text-secondary">
						{nameOf(m)}
						<input
							type="number"
							min="0"
							max="100"
							step="0.1"
							bind:value={percents[m.userId]}
							class="h-8 w-20 rounded-md border border-input bg-transparent px-2 text-right font-mono text-sm tabular-nums"
						/>
						%
					</label>
				{/each}
			</div>
		{/if}
		{#if dirty}
			<div class="flex items-center gap-3">
				<Button size="sm" variant="outline" disabled={saving || problem !== null} onclick={save}>
					Save split
				</Button>
				{#if problem}<span class="text-xs text-danger-600">{problem}</span>{/if}
			</div>
		{/if}
	</div>
{/if}

<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { Users } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import { cn } from '$lib/utils';
	import { validateShares, type MemberShare } from '$lib/shares.js';

	interface Props {
		accountId: string;
		ownerUserId: string;
		currentUserId: string;
		members: MemberShare[];
		workspaceUsers: { id: string; name: string }[];
		editable: boolean;
	}

	let { accountId, ownerUserId, currentUserId, members, workspaceUsers, editable }: Props =
		$props();

	const nameOf = (id: string) =>
		id === currentUserId ? 'You' : (workspaceUsers.find((u) => u.id === id)?.name ?? 'Someone');

	// Saved state, as shown to everyone. An account without members is 100% its owner's.
	const saved = $derived(
		members.length > 0 ? members : [{ userId: ownerUserId, share: null as number | null }]
	);
	const percentOf = (m: MemberShare, list: MemberShare[]) =>
		Math.round((m.share ?? 1 / list.length) * 1000) / 10;

	// ── Editor state (owner) ─────────────────────────────────────────────────────
	let selected = $state<string[]>([]);
	let custom = $state(false);
	let percents = $state<Record<string, number>>({});
	let saving = $state(false);

	function reset() {
		selected = saved.map((m) => m.userId);
		custom = saved.some((m) => m.share !== null);
		percents = Object.fromEntries(saved.map((m) => [m.userId, percentOf(m, saved)]));
	}
	$effect(() => {
		void members;
		reset();
	});

	function toggle(userId: string) {
		selected = selected.includes(userId)
			? selected.filter((id) => id !== userId)
			: [...selected, userId];
		if (!(userId in percents)) percents[userId] = 0;
	}

	const draft = $derived(
		selected.map((userId) => ({
			userId,
			share: custom ? (percents[userId] ?? 0) / 100 : null
		}))
	);
	const problem = $derived(validateShares(draft, { allowEqual: true }));
	const total = $derived(selected.reduce((t, id) => t + (percents[id] ?? 0), 0));
	const dirty = $derived(
		JSON.stringify(draft) !==
			JSON.stringify(saved.map((m) => ({ userId: m.userId, share: m.share })))
	);

	async function save() {
		saving = true;
		try {
			const res = await fetch(`/api/accounts/${accountId}/members`, {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ members: draft })
			});
			if (!res.ok) throw new Error((await res.json().catch(() => null))?.message ?? res.statusText);
			toast.success('Account split saved');
			await invalidateAll();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : 'Could not save');
		} finally {
			saving = false;
		}
	}
</script>

<Card.Root class="mb-6 border-border bg-surface">
	<Card.Header class="pb-3">
		<Card.Title class="text-sm font-semibold tracking-widest text-text-tertiary uppercase">
			Whose money
		</Card.Title>
	</Card.Header>
	<Card.Content class="pt-0">
		{#if !editable}
			<p class="flex items-center gap-2 text-sm text-text-secondary">
				<Users size={14} class="shrink-0 text-text-tertiary" />
				{#if saved.length === 1}
					100% {nameOf(saved[0].userId)}
				{:else}
					{saved.map((m) => `${nameOf(m.userId)} ${percentOf(m, saved)}%`).join(' · ')}
				{/if}
			</p>
		{:else}
			<p class="mb-3 text-xs text-text-tertiary">
				Members split this account's spending and income in your “Me” reports. A single transaction
				can still be assigned differently from its detail panel.
			</p>
			<div class="flex flex-col gap-2">
				{#each workspaceUsers as user (user.id)}
					{@const on = selected.includes(user.id)}
					<div
						class={cn(
							'flex items-center gap-3 rounded-lg border px-4 py-2.5',
							on ? 'border-primary-300 bg-primary-50' : 'border-border'
						)}
					>
						<label class="flex flex-1 cursor-pointer items-center gap-3 text-sm text-text-primary">
							<input
								type="checkbox"
								checked={on}
								onchange={() => toggle(user.id)}
								class="h-4 w-4 accent-primary-500"
							/>
							{user.id === currentUserId ? `${user.name} (you)` : user.name}
						</label>
						{#if on}
							{#if custom}
								<div class="flex items-center gap-1">
									<input
										type="number"
										min="0"
										max="100"
										step="0.1"
										aria-label={`Share of ${user.name}`}
										bind:value={percents[user.id]}
										class="h-8 w-20 rounded-md border border-input bg-transparent px-2 text-right font-mono text-sm tabular-nums"
									/>
									<span class="text-xs text-text-tertiary">%</span>
								</div>
							{:else}
								<span class="font-mono text-sm text-text-secondary tabular-nums">
									{Math.round(1000 / selected.length) / 10}%
								</span>
							{/if}
						{/if}
					</div>
				{/each}
			</div>

			<div class="mt-3 flex flex-wrap items-center justify-between gap-3">
				<div
					class="flex items-center gap-0.5 rounded-lg border border-border bg-surface-sunken p-0.5"
				>
					{#each [{ v: false, label: 'Equal split' }, { v: true, label: 'Custom %' }] as opt (opt.label)}
						<button
							type="button"
							onclick={() => (custom = opt.v)}
							class={cn(
								'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
								custom === opt.v
									? 'bg-surface-selected text-text-primary shadow-sm'
									: 'text-text-tertiary hover:text-text-secondary'
							)}
						>
							{opt.label}
						</button>
					{/each}
				</div>
				<div class="flex items-center gap-3">
					{#if custom}
						<span
							class={cn(
								'font-mono text-xs tabular-nums',
								Math.abs(total - 100) < 0.05 ? 'text-text-tertiary' : 'text-danger-600'
							)}
						>
							{Math.round(total * 10) / 10}% of 100%
						</span>
					{/if}
					{#if dirty}
						<Button size="sm" variant="ghost" disabled={saving} onclick={reset}>Cancel</Button>
					{/if}
					<Button size="sm" disabled={saving || !dirty || problem !== null} onclick={save}>
						Save
					</Button>
				</div>
			</div>
			{#if dirty && problem}
				<p class="mt-2 text-xs text-danger-600">{problem}</p>
			{/if}
			{#if selected.some((id) => id !== ownerUserId)}
				<p class="mt-2 text-xs text-text-tertiary">
					Members see this account's transactions in full.
				</p>
			{/if}
		{/if}
	</Card.Content>
</Card.Root>

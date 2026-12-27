<script lang="ts">
	import { enhance } from '$app/forms';
	import { Landmark } from '@lucide/svelte';
	import type { ActionData, PageData } from './$types';
	import { Button } from '$lib/components/ui/button';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	let selected = $state<string | null>(null);
	let busy = $state(false);
	const chosen = $derived(selected ?? form?.uid ?? data.pick?.accounts[0]?.uid ?? null);
</script>

<svelte:head>
	<title>Connect bank · Clair</title>
</svelte:head>

<div class="flex max-w-xl flex-col gap-5 px-4 py-6 md:px-8 md:py-8">
	<header class="flex items-center gap-3">
		<span
			class="flex size-10 items-center justify-center rounded-lg bg-surface-sunken text-text-secondary"
			aria-hidden="true"
		>
			<Landmark size={20} />
		</span>
		<h1 class="text-2xl font-semibold tracking-tight text-text-primary">Connect bank</h1>
	</header>

	{#if data.failure}
		<section class="flex flex-col gap-4 rounded-xl border border-border bg-surface p-5 sm:p-6">
			<p role="alert" class="text-sm text-danger-600">{data.failure}</p>
			<div><Button href="/accounts" variant="outline">Back to accounts</Button></div>
		</section>
	{:else if data.pick}
		<form
			method="POST"
			action="?/link"
			use:enhance={() => {
				busy = true;
				return async ({ update }) => {
					await update();
					busy = false;
				};
			}}
			class="flex flex-col gap-4 rounded-xl border border-border bg-surface p-5 sm:p-6"
		>
			<input type="hidden" name="requestId" value={data.pick.requestId} />
			<p class="text-sm text-text-secondary">
				The bank shared several accounts. Which one is
				<span class="font-semibold text-text-primary">{data.pick.account.displayName}</span
				>{#if data.pick.account.ibanLast4}
					<span class="font-mono"> ··{data.pick.account.ibanLast4}</span>{/if}?
			</p>
			<ul class="flex flex-col gap-2">
				{#each data.pick.accounts as a (a.uid)}
					<li>
						<label
							class="flex cursor-pointer items-center gap-3 rounded-lg border border-border px-4 py-3 has-checked:border-primary-500"
						>
							<input
								type="radio"
								name="uid"
								value={a.uid}
								checked={chosen === a.uid}
								onchange={() => (selected = a.uid)}
								class="accent-primary-500"
							/>
							<span class="grid min-w-0 flex-1">
								<span class="truncate text-sm font-semibold text-text-primary"
									>{a.name ?? 'Account'}</span
								>
								<span class="text-sm text-text-secondary">
									{#if a.ibanLast4}<span class="font-mono">··{a.ibanLast4}</span>{/if}
									{a.currency ?? ''}
								</span>
							</span>
						</label>
					</li>
				{/each}
			</ul>
			{#if form?.message}
				<p role="alert" class="text-sm text-danger-600">{form.message}</p>
				{#if form.mismatch}
					<label class="flex items-center gap-2.5 text-sm text-text-secondary">
						<input type="checkbox" name="confirmMismatch" class="size-4 accent-primary-500" />
						Link it anyway
					</label>
				{/if}
			{/if}
			<div class="flex justify-end gap-2">
				<Button href="/accounts/{data.pick.account.id}" variant="outline">Cancel</Button>
				<Button type="submit" disabled={busy || !chosen}
					>{busy ? 'Linking…' : 'Link account'}</Button
				>
			</div>
		</form>
	{/if}
</div>

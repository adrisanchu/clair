<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { Landmark } from '@lucide/svelte';
	import type { ActionData, PageData } from './$types';
	import { Button } from '$lib/components/ui/button';
	import Amount from '$lib/components/Amount.svelte';
	import { bankAccountTitle, cashAccountTypeLabel, prettyProduct } from '$lib/bank-sync';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	let selected = $state<string | null>(null);
	let busy = $state(false);
	const chosen = $derived(selected ?? form?.uid ?? data.pick?.suggestedUid ?? null);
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
			<div><Button href={resolve('/accounts')} variant="outline">Back to accounts</Button></div>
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
				The bank shared {data.pick.accounts.length} accounts. Which one is
				<span class="font-semibold text-text-primary">{data.pick.account.displayName}</span>?
			</p>
			<ul class="flex flex-col gap-2">
				{#each data.pick.accounts as a (a.uid)}
					{@const title = bankAccountTitle(a)}
					{@const type = prettyProduct(a.product) ? cashAccountTypeLabel(a.cashAccountType) : null}
					<li>
						<label
							class="flex items-center gap-3 rounded-lg border border-border px-4 py-3 has-checked:border-primary-500
							{a.linkedTo ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}"
						>
							<input
								type="radio"
								name="uid"
								value={a.uid}
								checked={chosen === a.uid}
								disabled={!!a.linkedTo}
								onchange={() => (selected = a.uid)}
								class="accent-primary-500"
							/>
							<span class="grid min-w-0 flex-1 gap-0.5">
								<span class="flex min-w-0 items-center gap-2">
									<span class="truncate text-sm font-semibold text-text-primary">{title}</span>
									{#if type}
										<span
											class="shrink-0 rounded-full bg-surface-sunken px-2 py-0.5 text-[11px] font-medium text-text-secondary"
											>{type}</span
										>
									{/if}
									{#if a.usage === 'ORGA'}
										<span
											class="shrink-0 rounded-full bg-surface-sunken px-2 py-0.5 text-[11px] font-medium text-text-secondary"
											>Business</span
										>
									{/if}
								</span>
								<span class="text-sm text-text-secondary">
									{#if a.ibanLast4}<span class="font-mono">··{a.ibanLast4}</span> ·{/if}
									{a.currency ?? ''}
									{#if a.name}<span class="text-text-tertiary"> · {a.name}</span>{/if}
								</span>
								{#if a.linkedTo}
									<span class="text-xs text-text-tertiary">Already feeds {a.linkedTo}</span>
								{/if}
							</span>
							{#if a.balance}
								<Amount
									value={a.balance.amount}
									currency={a.balance.currency}
									size="sm"
									colorize={false}
									showSign={false}
									class="shrink-0"
								/>
							{/if}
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
				<Button href={resolve(`/accounts/${data.pick.account.id}`)} variant="outline">Cancel</Button
				>
				<Button type="submit" disabled={busy || !chosen}
					>{busy ? 'Linking…' : 'Link account'}</Button
				>
			</div>
		</form>
	{/if}
</div>

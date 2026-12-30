<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import { Check, Copy, Landmark } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { formatRelativeTime } from '$lib/datetime';
	import type { BankSyncEnvironment } from '$lib/constants/bank-sync';

	// The person's own Enable Banking app ("bring your own app"): Clair stores the App ID and the
	// private key (encrypted) and signs every bank request with it. The key is never sent back.

	interface Props {
		credentials: {
			appId: string;
			environment: BankSyncEnvironment;
			verifiedAt: Date | string | null;
		} | null;
		callbackUrl: string;
	}
	let { credentials, callbackUrl }: Props = $props();

	let editing = $state(false);
	let appId = $state('');
	let privateKeyPem = $state('');
	let environment = $state<BankSyncEnvironment>('production');
	let busy = $state(false);
	let message = $state<string | null>(null);
	let copied = $state(false);

	const showForm = $derived(!credentials || editing);

	async function readKeyFile(e: Event) {
		const file = (e.currentTarget as HTMLInputElement).files?.[0];
		if (file) privateKeyPem = await file.text();
	}

	async function copyCallback() {
		await navigator.clipboard.writeText(callbackUrl);
		copied = true;
		setTimeout(() => (copied = false), 1500);
	}

	async function save(e: SubmitEvent) {
		e.preventDefault();
		busy = true;
		message = null;
		const res = await fetch('/api/bank-sync/credentials', {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ appId, privateKeyPem, environment })
		});
		busy = false;
		if (!res.ok) {
			message = (await res.json().catch(() => null))?.message ?? 'Could not save the app';
			return;
		}
		privateKeyPem = '';
		editing = false;
		toast.success('Enable Banking app connected');
		await invalidateAll();
	}

	async function remove() {
		if (!confirm('Remove your Enable Banking app? Every bank connection it opened stops syncing.'))
			return;
		busy = true;
		await fetch('/api/bank-sync/credentials', { method: 'DELETE' });
		busy = false;
		toast.success('Enable Banking app removed');
		await invalidateAll();
	}

	function startEdit() {
		appId = credentials?.appId ?? '';
		environment = credentials?.environment ?? 'production';
		editing = true;
	}
</script>

<section
	aria-labelledby="acc-bank-sync"
	class="flex flex-col gap-4 rounded-xl border border-border bg-surface p-5 sm:p-6"
>
	<div class="flex items-start gap-3">
		<span
			class="flex size-9 shrink-0 items-center justify-center rounded-lg bg-surface-sunken text-text-secondary"
			aria-hidden="true"
		>
			<Landmark size={18} />
		</span>
		<div class="grid gap-0.5">
			<h2 id="acc-bank-sync" class="text-base font-semibold text-text-primary">Bank sync</h2>
			<p class="text-sm text-text-secondary">
				Read your bank's transactions directly, with your own free
				<a
					href="https://enablebanking.com/cp/applications"
					target="_blank"
					rel="noopener"
					class="font-medium text-primary-600 underline-offset-2 hover:underline">Enable Banking</a
				> app. Read-only: Clair can never move money. CSV upload keeps working as before.
			</p>
		</div>
	</div>

	{#if credentials && !editing}
		<div
			class="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-surface-sunken px-4 py-3"
		>
			<div class="grid min-w-0 gap-0.5">
				<span class="truncate font-mono text-sm text-text-primary">{credentials.appId}</span>
				<span class="text-sm text-text-secondary">
					{credentials.environment === 'sandbox' ? 'Sandbox' : 'Production'} ·
					{credentials.verifiedAt
						? `checked ${formatRelativeTime(credentials.verifiedAt)}`
						: 'not checked yet'}
				</span>
			</div>
			<div class="flex gap-2">
				<Button variant="outline" size="sm" onclick={startEdit} disabled={busy}>Replace</Button>
				<Button variant="outline" size="sm" onclick={remove} disabled={busy}>Remove</Button>
			</div>
		</div>
		<p class="text-sm text-text-secondary">
			Connect an account from its page: open a Bankinter, CaixaBank or Revolut account and choose
			<span class="font-medium text-text-primary">Connect bank</span>.
		</p>
	{/if}

	{#if showForm}
		<ol class="flex list-decimal flex-col gap-1.5 pl-5 text-sm text-text-secondary">
			<li>
				In the Enable Banking Control Panel, create a <strong>Production</strong> application and
				let the browser generate its key (a <code>.pem</code> file named after the App ID).
			</li>
			<li class="flex flex-col gap-1.5">
				<span>Add this redirect URL to the application:</span>
				<span class="flex items-center gap-2">
					<code
						class="min-w-0 flex-1 truncate rounded-md bg-surface-sunken px-2.5 py-1.5 font-mono text-xs text-text-primary"
						>{callbackUrl}</code
					>
					<Button variant="outline" size="sm" onclick={copyCallback} aria-label="Copy redirect URL">
						{#if copied}<Check size={14} />{:else}<Copy size={14} />{/if}
					</Button>
				</span>
			</li>
			<li>
				Choose <strong>Activate by linking accounts</strong> and link the bank accounts you want to sync
				(free for your own accounts).
			</li>
			<li>Paste the App ID and the key below.</li>
		</ol>

		<form onsubmit={save} class="flex flex-col gap-4">
			<div class="grid gap-4 sm:grid-cols-[1fr_auto]">
				<div class="flex flex-col gap-1.5">
					<Label for="bs-app-id">App ID</Label>
					<Input
						id="bs-app-id"
						bind:value={appId}
						placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
						autocomplete="off"
						spellcheck={false}
						required
					/>
				</div>
				<div class="flex flex-col gap-1.5">
					<Label for="bs-env">Environment</Label>
					<select
						id="bs-env"
						bind:value={environment}
						class="h-9 rounded-md border border-border bg-surface px-3 text-sm text-text-primary"
					>
						<option value="production">Production</option>
						<option value="sandbox">Sandbox</option>
					</select>
				</div>
			</div>
			<div class="flex flex-col gap-1.5">
				<Label for="bs-key">Private key</Label>
				<input
					type="file"
					accept=".pem,.key,application/x-pem-file"
					onchange={readKeyFile}
					class="text-sm text-text-secondary file:mr-3 file:rounded-md file:border file:border-border file:bg-surface file:px-3 file:py-1.5 file:text-sm file:text-text-primary"
				/>
				<textarea
					id="bs-key"
					bind:value={privateKeyPem}
					rows="4"
					placeholder="-----BEGIN PRIVATE KEY-----"
					spellcheck={false}
					required
					class="rounded-md border border-border bg-surface px-3 py-2 font-mono text-xs text-text-primary"
				></textarea>
				<p class="text-xs text-text-tertiary">
					Stored encrypted and never shown again. Clair tests it against Enable Banking before
					saving.
				</p>
			</div>
			{#if message}
				<p role="alert" class="text-sm text-danger-600">{message}</p>
			{/if}
			<div class="flex justify-end gap-2">
				{#if editing}
					<Button variant="outline" onclick={() => (editing = false)} disabled={busy}>Cancel</Button
					>
				{/if}
				<Button type="submit" disabled={busy}>{busy ? 'Checking…' : 'Save and test'}</Button>
			</div>
		</form>
	{/if}
</section>

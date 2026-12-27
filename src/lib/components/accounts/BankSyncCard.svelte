<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { invalidateAll, replaceState } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import { Landmark, RefreshCw } from '@lucide/svelte';
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import { formatFullDateTime, formatRelativeTime } from '$lib/datetime';
	import { CONSENT_WARNING_DAYS, type BankConnectionStatus } from '$lib/constants/bank-sync';

	// Bank sync for one account: connect it to the bank (Enable Banking), sync on demand,
	// reconnect when the consent ends, disconnect. Sync is manual: nothing runs in the background.

	interface Props {
		accountId: string;
		institutionName: string;
		hasCredentials: boolean;
		link: {
			aspspName: string;
			status: BankConnectionStatus;
			validUntil: Date | string | null;
			lastSyncedAt: Date | string | null;
			lastError: string | null;
			connectedByMe: boolean;
		} | null;
		canDisconnect: boolean;
	}
	let { accountId, institutionName, hasCredentials, link, canDisconnect }: Props = $props();

	let aspsps = $state<{ name: string; country: string }[] | null>(null);
	let aspspName = $state('');
	let loadingBanks = $state(false);
	let busy = $state<'connect' | 'sync' | 'disconnect' | null>(null);
	let error = $state<string | null>(null);

	const needsReconnect = $derived(!!link && link.status !== 'active');
	const daysLeft = $derived(
		link?.validUntil
			? Math.floor((new Date(link.validUntil).getTime() - Date.now()) / 86_400_000)
			: null
	);

	onMount(() => {
		if (page.url.searchParams.get('bankSync') === 'connected') {
			toast.success('Bank connected. Choose Sync now to read its transactions.');
			// Same page, without the ?bankSync=connected flag
			replaceState(resolve(`/accounts/${accountId}`), page.state);
		}
	});

	/** The bank list, with this account's bank preselected by name. */
	async function loadBanks() {
		loadingBanks = true;
		error = null;
		const res = await fetch('/api/bank-sync/aspsps?country=ES');
		loadingBanks = false;
		if (!res.ok) {
			error = (await res.json().catch(() => null))?.message ?? 'Could not load the bank list';
			return;
		}
		aspsps = (await res.json()).aspsps;
		const wanted = (link?.aspspName ?? institutionName).toLowerCase().replace(/\s+/g, '');
		aspspName =
			aspsps!.find((a) => a.name.toLowerCase().replace(/\s+/g, '') === wanted)?.name ??
			aspsps!.find((a) => {
				const n = a.name.toLowerCase().replace(/\s+/g, '');
				return n.includes(wanted) || wanted.includes(n);
			})?.name ??
			'';
	}

	async function connect() {
		if (!aspspName) return;
		busy = 'connect';
		error = null;
		const res = await fetch(`/api/accounts/${accountId}/connect`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ aspspName, aspspCountry: 'ES' })
		});
		if (!res.ok) {
			busy = null;
			error = (await res.json().catch(() => null))?.message ?? 'Could not start the bank login';
			return;
		}
		// Off to the bank's login (Enable Banking): it sends the user back to /bank-sync/callback.
		window.location.href = (await res.json()).url;
	}

	async function sync() {
		busy = 'sync';
		error = null;
		const res = await fetch(`/api/accounts/${accountId}/sync`, { method: 'POST' });
		busy = null;
		const body = await res.json().catch(() => null);
		if (!res.ok || !body?.ok) {
			error = body?.message ?? 'Sync failed';
			await invalidateAll();
			return;
		}
		const parts = [
			`${body.imported} new`,
			body.statusUpdates > 0 ? `${body.statusUpdates} updated` : null,
			body.flagged > 0 ? `${body.flagged} to review` : null
		].filter(Boolean);
		toast.success(`Synced: ${parts.join(' · ')}`, {
			description:
				body.unresolvedTransfers?.length > 0
					? `${body.unresolvedTransfers.length} possible transfers to check in Transfers.`
					: undefined,
			action:
				body.imported > 0
					? {
							label: 'View',
							onClick: () =>
								(window.location.href = `/transactions?upload=${body.uploadId}&outcome=inserted`)
						}
					: undefined
		});
		await invalidateAll(); // also re-runs the untagged count, so the AI offer appears
	}

	async function disconnect() {
		if (!confirm('Stop syncing this account? Its transactions stay in Clair.')) return;
		busy = 'disconnect';
		await fetch(`/api/accounts/${accountId}/connect`, { method: 'DELETE' });
		busy = null;
		toast.success('Bank disconnected');
		await invalidateAll();
	}
</script>

<Card.Root class="mb-6 border-border bg-surface">
	<Card.Header class="pb-3">
		<div class="flex items-center justify-between gap-3">
			<Card.Title class="text-sm font-semibold tracking-widest text-text-tertiary uppercase">
				Bank sync
			</Card.Title>
			{#if link && !needsReconnect}
				<Button size="sm" class="gap-1.5 text-xs" onclick={sync} disabled={busy !== null}>
					<RefreshCw size={13} class={busy === 'sync' ? 'animate-spin' : ''} />
					{busy === 'sync' ? 'Syncing…' : 'Sync now'}
				</Button>
			{/if}
		</div>
	</Card.Header>
	<Card.Content class="flex flex-col gap-3 pt-0 text-sm">
		{#if !hasCredentials && !link}
			<p class="text-text-secondary">
				Read this account's transactions straight from the bank instead of uploading files.
				<a href={resolve('/account')} class="font-medium text-primary-600 hover:underline"
					>Set up bank sync in your account →</a
				>
			</p>
		{:else if link}
			<div class="flex items-start gap-3">
				<span
					class="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-sunken text-text-secondary"
					aria-hidden="true"
				>
					<Landmark size={16} />
				</span>
				<div class="grid min-w-0 flex-1 gap-0.5">
					<span class="font-medium text-text-primary">
						{link.aspspName}
						{#if needsReconnect}
							<span
								class="ml-1 rounded-full bg-warning-50 px-2 py-0.5 text-xs font-semibold text-warning-600"
								>Needs reconnecting</span
							>
						{/if}
					</span>
					<span class="text-text-secondary">
						{#if link.lastSyncedAt}
							<span title={formatFullDateTime(link.lastSyncedAt)}
								>Synced {formatRelativeTime(link.lastSyncedAt)}</span
							>
						{:else}
							Not synced yet
						{/if}
						{#if daysLeft !== null && !needsReconnect}
							·
							<span class={daysLeft <= CONSENT_WARNING_DAYS ? 'font-medium text-warning-600' : ''}>
								consent {daysLeft <= 0 ? 'ends today' : `ends in ${daysLeft} days`}
							</span>
						{/if}
					</span>
				</div>
			</div>
			{#if link.lastError && needsReconnect}
				<p class="text-text-secondary">{link.lastError}</p>
			{/if}
		{/if}

		{#if hasCredentials && (!link || needsReconnect)}
			{#if aspsps === null}
				<div>
					<Button
						size="sm"
						variant={link ? 'default' : 'outline'}
						onclick={loadBanks}
						disabled={loadingBanks}
					>
						{loadingBanks ? 'Loading banks…' : link ? 'Reconnect' : 'Connect bank'}
					</Button>
				</div>
			{:else}
				<div class="flex flex-wrap items-center gap-2">
					<select
						bind:value={aspspName}
						aria-label="Bank"
						class="h-8 min-w-0 flex-1 rounded-md border border-border bg-surface px-2 text-sm text-text-primary"
					>
						<option value="" disabled>Choose your bank</option>
						{#each aspsps as a (a.name)}
							<option value={a.name}>{a.name}</option>
						{/each}
					</select>
					<Button size="sm" onclick={connect} disabled={!aspspName || busy !== null}>
						{busy === 'connect' ? 'Opening the bank…' : 'Continue to the bank'}
					</Button>
				</div>
				<p class="text-xs text-text-tertiary">
					You'll log in at your bank and approve read-only access. CaixaBank opens its app;
					Bankinter asks for your web login. Connecting the same bank login again ends any earlier
					connection to it.
				</p>
			{/if}
		{:else if !hasCredentials && link && needsReconnect}
			<p class="text-text-secondary">
				{link.connectedByMe
					? 'Set up your Enable Banking app again in your account to reconnect.'
					: 'The person who connected this account can reconnect it.'}
			</p>
		{/if}

		{#if error}
			<p role="alert" class="text-danger-600">{error}</p>
		{/if}

		{#if link && canDisconnect}
			<div>
				<button
					type="button"
					class="text-xs text-text-tertiary transition-colors hover:text-danger-600"
					onclick={disconnect}
					disabled={busy !== null}
				>
					Disconnect bank
				</button>
			</div>
		{/if}
	</Card.Content>
</Card.Root>

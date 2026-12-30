<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { afterNavigate, invalidateAll, replaceState } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import { format } from 'date-fns';
	import { Check, Eye, History, Landmark, RefreshCw } from '@lucide/svelte';
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import Amount from '$lib/components/Amount.svelte';
	import BankSyncPreviewDialog from './BankSyncPreviewDialog.svelte';
	import { formatFullDateTime, formatRelativeTime } from '$lib/datetime';
	import { bankAccountTitle, prettyProduct } from '$lib/bank-sync';
	import {
		CONSENT_WARNING_DAYS,
		type BankAuthPurpose,
		type BankConnectionStatus
	} from '$lib/constants/bank-sync';

	// Bank sync for one account: connect it to the bank (Enable Banking), sync on demand,
	// reconnect when the consent ends, disconnect. Sync is manual: nothing runs in the background.

	interface Props {
		account: {
			id: string;
			displayName: string;
			institutionName: string;
			ibanLast4: string | null;
			currentBalance: number;
			currency: string;
		};
		hasCredentials: boolean;
		link: {
			aspspName: string;
			aspspCountry: string;
			status: BankConnectionStatus;
			validUntil: Date | string | null;
			lastSyncedAt: Date | string | null;
			syncedThrough: Date | string | null;
			lastError: string | null;
			connectedByMe: boolean;
			product: string | null;
			cashAccountType: string | null;
			ibanLast4: string | null;
			lastBalance: number | null;
			lastBalanceDate: Date | string | null;
			lastSyncSummary: {
				mode?: 'incremental' | 'history';
				oldest?: string | null;
				imported: number;
				updated: number;
				flagged: number;
				uploadId: string;
			} | null;
			historyFrom: Date | string | null;
			/** When the bank stops sharing history older than 90 days (a short time after login). */
			historyWindowEndsAt: Date | string;
		} | null;
		canDisconnect: boolean;
		/** The account's owner: may rename it and correct its IBAN digits. */
		canEdit: boolean;
	}
	let { account, hasCredentials, link, canDisconnect, canEdit }: Props = $props();
	const accountId = $derived(account.id);

	let aspsps = $state<{ name: string; country: string }[] | null>(null);
	let aspspName = $state('');
	let loadingBanks = $state(false);
	let busy = $state<'connect' | 'sync' | 'history' | 'disconnect' | null>(null);
	let error = $state<string | null>(null);
	let previewOpen = $state(false);

	// The history window closes a few minutes after the bank login: tick so the card follows it.
	let now = $state(Date.now());
	$effect(() => {
		const id = setInterval(() => (now = Date.now()), 15_000);
		return () => clearInterval(id);
	});
	const historyWindowOpen = $derived(!!link && new Date(link.historyWindowEndsAt).getTime() > now);
	const windowMinutesLeft = $derived(
		link ? Math.max(1, Math.ceil((new Date(link.historyWindowEndsAt).getTime() - now) / 60_000)) : 0
	);
	let previewHistory = $state(false);

	const needsReconnect = $derived(!!link && link.status !== 'active');
	const day = (d: Date | string) => format(new Date(d), 'd MMM yyyy');

	// The bank account behind this Clair account, as the bank names it.
	const bankTitle = $derived(link ? bankAccountTitle(link) : null);
	// Bank vs Clair balance: Clair anchors to the bank's balance on every sync, so a difference
	// means something changed since (a file upload, a manual edit, a balance adjustment).
	const balanceDiff = $derived(
		link?.lastBalance != null ? account.currentBalance - link.lastBalance : null
	);
	// One-click fixes for the owner: the bank's IBAN digits, and a name better than the bank's.
	const digitsDiffer = $derived(!!link?.ibanLast4 && account.ibanLast4 !== link.ibanLast4);
	const suggestedName = $derived.by(() => {
		const product = prettyProduct(link?.product);
		if (!link || !product) return null;
		const generic = [account.institutionName, link.aspspName].map((n) =>
			n
				.trim()
				.toLowerCase()
				.replace(/\s*\(.*\)$/, '')
		);
		return generic.includes(account.displayName.trim().toLowerCase())
			? `${link.aspspName} ${product}`
			: null;
	});
	const daysLeft = $derived(
		link?.validUntil
			? Math.floor((new Date(link.validUntil).getTime() - Date.now()) / 86_400_000)
			: null
	);

	// Back from the bank login (?bankSync=connected[&then=…]). afterNavigate, not onMount: the
	// callback redirects here with a full page load, and replaceState throws until the router is
	// initialised, which would leave the card half-mounted (dead buttons). Runs once.
	let handledReturn = false;
	afterNavigate(() => {
		if (handledReturn || page.url.searchParams.get('bankSync') !== 'connected') return;
		handledReturn = true;
		const then = page.url.searchParams.get('then');
		// Same page, without the ?bankSync=connected flag
		replaceState(resolve(`/accounts/${accountId}`), page.state);
		// Back from a login started to read older history: do it now, while the bank allows.
		if (then === 'history') {
			toast.success('Bank connected. Fetching the older history…');
			sync('history');
		} else if (then === 'preview_history') {
			previewHistory = true;
			previewOpen = true;
		} else {
			toast.success('Bank connected. Choose Sync now to read its transactions.');
		}
	});

	/**
	 * Log in at the bank again (same bank, no picker). With a purpose, the card runs the history
	 * fetch or preview once the user is back.
	 */
	async function reconnect(purpose: BankAuthPurpose = 'connect') {
		if (!link) return;
		busy = 'connect';
		error = null;
		const res = await fetch(`/api/accounts/${accountId}/connect`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ aspspName: link.aspspName, aspspCountry: link.aspspCountry, purpose })
		});
		if (!res.ok) {
			busy = null;
			error = (await res.json().catch(() => null))?.message ?? 'Could not start the bank login';
			return;
		}
		window.location.href = (await res.json()).url;
	}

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
		const wanted = (link?.aspspName ?? account.institutionName).toLowerCase().replace(/\s+/g, '');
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

	async function sync(mode: 'incremental' | 'history' = 'incremental') {
		busy = mode === 'history' ? 'history' : 'sync';
		error = null;
		const res = await fetch(`/api/accounts/${accountId}/sync`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ mode })
		});
		busy = null;
		const body = await res.json().catch(() => null);
		if (!res.ok || !body?.ok) {
			error = body?.message ?? 'Sync failed';
			await invalidateAll();
			return;
		}
		if (body.mode === 'history')
			toast.success(
				body.oldest
					? `The bank's history goes back to ${day(body.oldest)}`
					: 'The bank returned no older transactions'
			);
		const parts = [
			`${body.imported} new`,
			body.statusUpdates > 0 ? `${body.statusUpdates} updated` : null,
			body.flagged > 0 ? `${body.flagged} to review` : null,
			body.resolvedReviews > 0 ? `${body.resolvedReviews} duplicates removed from review` : null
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

	async function patchAccount(body: { displayName?: string; ibanLast4?: string }, done: string) {
		const res = await fetch(`/api/accounts/${accountId}`, {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(body)
		});
		if (!res.ok) {
			toast.error((await res.json().catch(() => null))?.message ?? 'Could not update the account');
			return;
		}
		toast.success(done);
		await invalidateAll();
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
				<div class="flex gap-2">
					<Button
						size="sm"
						variant="outline"
						class="gap-1.5 text-xs"
						onclick={() => (previewOpen = true)}
						disabled={busy !== null}
						title="See what a sync would import, without saving anything"
					>
						<Eye size={13} />
						Preview
					</Button>
					<Button size="sm" class="gap-1.5 text-xs" onclick={() => sync()} disabled={busy !== null}>
						<RefreshCw size={13} class={busy === 'sync' ? 'animate-spin' : ''} />
						{busy === 'sync' ? 'Syncing…' : 'Sync now'}
					</Button>
				</div>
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
					<span class="flex flex-wrap items-center gap-x-1.5 font-medium text-text-primary">
						<span>{link.aspspName} · {bankTitle}</span>
						{#if link.ibanLast4}
							<span class="font-mono text-text-secondary">··{link.ibanLast4}</span>
						{/if}
						{#if needsReconnect}
							<span
								class="rounded-full bg-warning-50 px-2 py-0.5 text-xs font-semibold text-warning-600"
								>Needs reconnecting</span
							>
						{/if}
					</span>
					<span class="text-text-secondary">
						{#if link.lastSyncedAt}
							<span title={formatFullDateTime(link.lastSyncedAt)}
								>Synced {formatRelativeTime(link.lastSyncedAt)}</span
							>
							{#if link.lastSyncSummary}
								·
								{#if link.lastSyncSummary.imported > 0}
									<a
										href="{resolve('/transactions')}?upload={link.lastSyncSummary
											.uploadId}&outcome=inserted"
										class="text-primary-600 hover:underline">{link.lastSyncSummary.imported} new</a
									>
								{:else}
									nothing new
								{/if}
								{#if link.lastSyncSummary.updated > 0}
									· {link.lastSyncSummary.updated} updated{/if}
								{#if link.lastSyncSummary.flagged > 0}
									· <span class="text-warning-600">{link.lastSyncSummary.flagged} to review</span
									>{/if}
							{/if}
						{:else}
							Not synced yet
						{/if}
					</span>
				</div>
			</div>

			<dl class="grid gap-3 rounded-lg bg-surface-sunken px-4 py-3 sm:grid-cols-3">
				<div class="grid gap-0.5">
					<dt class="text-xs text-text-tertiary">Bank balance</dt>
					<dd class="grid gap-0.5">
						{#if link.lastBalance !== null}
							<Amount
								value={link.lastBalance}
								currency={account.currency}
								size="sm"
								colorize={false}
								showSign={false}
							/>
							<span class="text-xs text-text-tertiary">
								{#if link.lastBalanceDate}on {day(link.lastBalanceDate)} ·{/if}
								{#if balanceDiff !== null && Math.abs(balanceDiff) < 0.005}
									<span class="inline-flex items-center gap-0.5 text-success-600"
										><Check size={12} /> matches Clair</span
									>
								{:else if balanceDiff !== null}
									<span class="text-warning-600"
										>Clair is <Amount
											value={balanceDiff}
											currency={account.currency}
											size="xs"
											colorize={false}
										/> off</span
									>
								{/if}
							</span>
						{:else}
							<span class="text-text-tertiary">After the first sync</span>
						{/if}
					</dd>
				</div>
				<div class="grid gap-0.5">
					<dt class="text-xs text-text-tertiary">Bank transactions</dt>
					<dd class="text-text-primary">
						{#if link.syncedThrough}
							{link.historyFrom ? day(link.historyFrom) : '…'} – {day(link.syncedThrough)}
						{:else}
							—
						{/if}
					</dd>
				</div>
				<div class="grid gap-0.5">
					<dt class="text-xs text-text-tertiary">Consent</dt>
					<dd class="text-text-primary">
						{#if link.validUntil && !needsReconnect}
							until {day(link.validUntil)}
							<span
								class="block text-xs {daysLeft !== null && daysLeft <= CONSENT_WARNING_DAYS
									? 'font-medium text-warning-600'
									: 'text-text-tertiary'}"
							>
								{daysLeft !== null && daysLeft <= 0 ? 'ends today' : `${daysLeft} days left`}
							</span>
						{:else if needsReconnect}
							<span class="text-warning-600">ended</span>
						{:else}
							—
						{/if}
					</dd>
				</div>
			</dl>

			{#if !needsReconnect && hasCredentials && link.connectedByMe}
				<div class="flex flex-wrap items-center gap-x-3 gap-y-2 text-text-secondary">
					<span class="min-w-0 flex-1">
						{#if historyWindowOpen}
							The bank shares its full history for about {windowMinutesLeft}
							{windowMinutesLeft === 1 ? 'more minute' : 'more minutes'}.
						{:else}
							Banks share history older than 90 days only for a short time after you log in.
						{/if}
					</span>
					<Button
						size="sm"
						variant="outline"
						class="h-7 gap-1.5 text-xs"
						disabled={busy !== null}
						onclick={() => (historyWindowOpen ? sync('history') : reconnect('history'))}
					>
						<History size={13} />
						{busy === 'history'
							? 'Fetching history…'
							: historyWindowOpen
								? 'Fetch older history'
								: 'Log in to fetch older history'}
					</Button>
				</div>
			{/if}

			{#if canEdit && (digitsDiffer || suggestedName)}
				<div class="flex flex-col gap-2">
					{#if digitsDiffer}
						<p class="flex flex-wrap items-center gap-x-2 gap-y-1 text-text-secondary">
							<span>
								The bank says this account ends in
								<span class="font-mono text-text-primary">··{link.ibanLast4}</span
								>{#if account.ibanLast4}, Clair has <span class="font-mono"
										>··{account.ibanLast4}</span
									>{/if}.
							</span>
							<Button
								size="sm"
								variant="outline"
								class="h-7 text-xs"
								onclick={() =>
									patchAccount(
										{ ibanLast4: link!.ibanLast4! },
										`IBAN digits set to ··${link!.ibanLast4}`
									)}
							>
								Use ··{link.ibanLast4}
							</Button>
						</p>
					{/if}
					{#if suggestedName}
						<p class="flex flex-wrap items-center gap-x-2 gap-y-1 text-text-secondary">
							<span>The bank calls it <span class="text-text-primary">{bankTitle}</span>.</span>
							<Button
								size="sm"
								variant="outline"
								class="h-7 text-xs"
								onclick={() =>
									patchAccount({ displayName: suggestedName! }, `Renamed to ${suggestedName}`)}
							>
								Rename to “{suggestedName}”
							</Button>
						</p>
					{/if}
				</div>
			{/if}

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
						onclick={() => (link ? reconnect() : loadBanks())}
						disabled={loadingBanks || busy !== null}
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
					You'll log in at your bank and approve read-only access. CaixaBank and Revolut open their
					app; Bankinter asks for your web login. Connecting the same bank login again ends any
					earlier connection to it.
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

{#if link && !needsReconnect}
	<BankSyncPreviewDialog
		bind:open={previewOpen}
		{accountId}
		accountName={account.displayName}
		currency={account.currency}
		clairBalance={account.currentBalance}
		{historyWindowOpen}
		bind:history={previewHistory}
		onSync={() => sync(previewHistory ? 'history' : 'incremental')}
		onReconnect={() => reconnect('preview_history')}
	/>
{/if}

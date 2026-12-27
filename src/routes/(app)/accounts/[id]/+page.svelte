<script lang="ts">
	import { goto, invalidateAll } from '$app/navigation';
	import { format } from 'date-fns';
	import { formatFullDateTime, formatRelativeTime } from '$lib/datetime';
	import {
		ArrowLeft,
		Upload,
		Plus,
		Trash2,
		Check,
		X,
		Lock,
		BarChart2,
		Eye,
		Wallet
	} from '@lucide/svelte';
	import AccountBalance from '$lib/components/accounts/AccountBalance.svelte';
	import BankLogo from '$lib/components/BankLogo.svelte';
	import AddTransactionSheet from '$lib/components/transactions/AddTransactionSheet.svelte';
	import UploadCsvDialog from '$lib/components/accounts/UploadCsvDialog.svelte';
	import AdjustBalanceDialog from '$lib/components/accounts/AdjustBalanceDialog.svelte';
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { toast } from 'svelte-sonner';
	import JointAccountCard from '$lib/components/accounts/JointAccountCard.svelte';
	import BankSyncCard from '$lib/components/accounts/BankSyncCard.svelte';
	import type { PageData } from './$types';
	import type { AccountVisibility } from '$lib/types';

	let { data }: { data: PageData } = $props();

	const isCash = $derived(data.account.accountType === 'cash');

	let renaming = $state(false);
	let renameValue = $state(data.account.displayName);
	let renameSubmitting = $state(false);
	let deleteConfirm = $state(false);
	let visibilityUpdating = $state(false);
	let addTxOpen = $state(false);
	let uploadOpen = $state(false);
	let adjustBalanceOpen = $state(false);

	async function submitRename() {
		if (!renameValue.trim() || renameValue === data.account.displayName) {
			renaming = false;
			renameValue = data.account.displayName;
			return;
		}
		renameSubmitting = true;
		await fetch(`/api/accounts/${data.account.id}`, {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ displayName: renameValue.trim() })
		});
		renaming = false;
		renameSubmitting = false;
		await invalidateAll();
	}

	// Last 4 IBAN digits: matched against the ones some banks export to link transfers.
	let editingIban = $state(false);
	let ibanValue = $state('');
	let ibanSubmitting = $state(false);
	let ibanError = $state<string | null>(null);

	function editIban() {
		ibanValue = data.account.ibanLast4 ?? '';
		ibanError = null;
		editingIban = true;
	}

	async function submitIban() {
		const value = ibanValue.trim();
		if (value === data.account.ibanLast4) {
			editingIban = false;
			return;
		}
		if (!/^\d{4}$/.test(value)) {
			ibanError = 'Enter exactly 4 digits';
			return;
		}
		ibanSubmitting = true;
		const res = await fetch(`/api/accounts/${data.account.id}`, {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ ibanLast4: value })
		});
		ibanSubmitting = false;
		if (!res.ok) {
			ibanError = 'Could not save';
			return;
		}
		editingIban = false;
		await invalidateAll();
	}

	async function deleteAccount() {
		await fetch(`/api/accounts/${data.account.id}`, { method: 'DELETE' });
		goto('/accounts');
	}

	async function setVisibility(v: AccountVisibility) {
		if (v === data.account.visibility || visibilityUpdating) return;
		visibilityUpdating = true;
		const res = await fetch(`/api/accounts/${data.account.id}`, {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ visibility: v })
		});
		visibilityUpdating = false;
		// e.g. a joint account must stay visible to its members
		if (!res.ok)
			toast.error((await res.json().catch(() => null))?.message ?? 'Could not change sharing');
		await invalidateAll();
	}

	function formatUploadRange(from: Date | string | null, to: Date | string | null): string {
		if (!from) return '—';
		const f = new Date(from);
		const t = to ? new Date(to) : f;
		if (f.getFullYear() === t.getFullYear() && f.getMonth() === t.getMonth()) {
			return format(f, 'MMM yyyy');
		}
		return `${format(f, 'MMM yyyy')} – ${format(t, 'MMM yyyy')}`;
	}

	const visibilityOptions: {
		value: AccountVisibility;
		label: string;
		description: string;
		icon: typeof Lock;
	}[] = [
		{
			value: 'private',
			label: 'Private',
			description: 'Only you can see this account',
			icon: Lock
		},
		{
			value: 'stats_only',
			label: 'Stats only',
			description: `${data.partner?.name ?? 'Your partner'} sees totals and category breakdowns, but not individual transactions`,
			icon: BarChart2
		},
		{
			value: 'full',
			label: 'Full access',
			description: `${data.partner?.name ?? 'Your partner'} can see all transactions and upload CSVs`,
			icon: Eye
		}
	];
</script>

<div class="max-w-2xl px-4 py-6 md:px-8 md:py-8">
	<!-- Back -->
	<a
		href="/accounts"
		class="mb-6 inline-flex items-center gap-1.5 text-sm text-text-secondary transition-colors hover:text-text-primary"
	>
		<ArrowLeft size={15} />
		Accounts
	</a>

	<!-- Account header -->
	<div class="mb-8 flex items-center gap-3">
		{#if isCash}
			<div
				class="flex size-12 shrink-0 items-center justify-center rounded-xl bg-surface-sunken text-text-secondary"
			>
				<Wallet size={24} />
			</div>
		{:else}
			<BankLogo
				name={data.account.displayName}
				bankProfileId={data.account.bankProfileId ?? undefined}
				size="lg"
			/>
		{/if}
		<div class="min-w-0 flex-1">
			{#if renaming}
				<div class="flex items-center gap-2">
					<Input
						bind:value={renameValue}
						onkeydown={(e: KeyboardEvent) => {
							if (e.key === 'Enter') submitRename();
							if (e.key === 'Escape') {
								renaming = false;
								renameValue = data.account.displayName;
							}
						}}
						class="h-8 text-lg font-semibold"
						autofocus
						disabled={renameSubmitting}
					/>
					<Button size="icon-sm" variant="ghost" onclick={submitRename} disabled={renameSubmitting}>
						<Check size={14} />
					</Button>
					<Button
						size="icon-sm"
						variant="ghost"
						onclick={() => {
							renaming = false;
							renameValue = data.account.displayName;
						}}
					>
						<X size={14} />
					</Button>
				</div>
			{:else}
				<div class="flex items-center gap-2">
					<h1 class="truncate text-xl font-semibold text-text-primary">
						{data.account.displayName}
					</h1>
					{#if !data.isOwner}
						<span
							class="shrink-0 rounded-sm bg-primary-100 px-1.5 py-0.5 text-[10px] font-medium text-primary-700"
						>
							Shared
						</span>
					{/if}
					{#if data.isOwner}
						<button
							onclick={() => (renaming = true)}
							class="shrink-0 text-xs text-text-tertiary transition-colors hover:text-primary-600"
						>
							Rename
						</button>
					{/if}
				</div>
			{/if}
			{#if editingIban}
				<div class="mt-1 flex items-center gap-2">
					<Input
						bind:value={ibanValue}
						onkeydown={(e: KeyboardEvent) => {
							if (e.key === 'Enter') submitIban();
							if (e.key === 'Escape') editingIban = false;
						}}
						aria-label="Last 4 digits of the IBAN"
						inputmode="numeric"
						maxlength={4}
						class="h-7 w-20 font-mono text-sm"
						autofocus
						disabled={ibanSubmitting}
					/>
					<Button size="icon-sm" variant="ghost" onclick={submitIban} disabled={ibanSubmitting}>
						<Check size={14} />
					</Button>
					<Button size="icon-sm" variant="ghost" onclick={() => (editingIban = false)}>
						<X size={14} />
					</Button>
					{#if ibanError}<span class="text-xs text-danger-600">{ibanError}</span>{/if}
				</div>
			{:else}
				<p class="mt-0.5 text-sm text-text-tertiary">
					{#if isCash}
						Cash · {data.account.currency}
					{:else if data.isOwner}
						<button
							onclick={editIban}
							title="Edit the last 4 digits of the IBAN"
							class="underline decoration-dotted underline-offset-2 transition-colors hover:text-primary-600"
							>···{data.account.ibanLast4}</button
						>
						· {data.account.currency} · {data.account.institutionName}
					{:else}
						···{data.account.ibanLast4} · {data.account.currency} ·
						{data.account.institutionName}
					{/if}
				</p>
			{/if}
		</div>
	</div>

	<!-- Balance + status -->
	<div class="mb-8 flex items-end justify-between">
		<div>
			<p class="mb-1 text-xs font-semibold tracking-widest text-text-tertiary uppercase">Balance</p>
			<AccountBalance
				value={data.account.currentBalance}
				currency={data.account.currency}
				balanceEur={data.account.balanceEur}
				eurPartial={data.account.eurPartial}
				netInvested={data.account.netInvested}
				size="2xl"
				colorize={false}
			/>
			<button
				type="button"
				class="mt-2 text-xs font-medium text-primary-600 hover:underline"
				onclick={() => (adjustBalanceOpen = true)}
			>
				Adjust balance
			</button>
		</div>
		<span
			class="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium
			{data.account.status === 'active'
				? 'bg-success-50 text-success-600'
				: 'bg-surface-sunken text-text-tertiary'}"
		>
			<span
				class="h-1.5 w-1.5 rounded-full {data.account.status === 'active'
					? 'bg-success-500'
					: 'bg-text-tertiary'}"
			></span>
			{data.account.status === 'active' ? 'Active' : 'No data'}
		</span>
	</div>

	<!-- Manual actions (cash accounts) -->
	{#if isCash && (data.isOwner || data.account.visibility === 'full')}
		<div class="mb-8 flex flex-wrap items-center gap-2">
			<Button size="sm" class="gap-1.5" onclick={() => (addTxOpen = true)}>
				<Plus size={14} />
				Add transaction
			</Button>
			<Button size="sm" variant="outline" class="gap-1.5" onclick={() => (uploadOpen = true)}>
				<Upload size={14} />
				Upload CSV
			</Button>
			<a
				href="/transactions?accountId={data.account.id}"
				class="ml-auto text-sm text-primary-600 hover:underline"
			>
				View transactions →
			</a>
		</div>
	{/if}

	<!-- Bank sync (Enable Banking): supported banks only, for whoever can import into the account -->
	{#if data.bankSync.available && (data.isOwner || data.account.visibility === 'full')}
		<BankSyncCard
			accountId={data.account.id}
			institutionName={data.account.institutionName}
			hasCredentials={data.bankSync.hasCredentials}
			link={data.bankSync.link}
			canDisconnect={data.isOwner || !!data.bankSync.link?.connectedByMe}
		/>
	{/if}

	<!-- Upload history (owner, or full-access partner) -->
	{#if data.isOwner || data.account.visibility === 'full'}
		<Card.Root class="mb-6 border-border bg-surface">
			<Card.Header class="pb-3">
				<div class="flex items-center justify-between">
					<Card.Title class="text-sm font-semibold tracking-widest text-text-tertiary uppercase">
						Upload history
					</Card.Title>
					<Button
						size="sm"
						variant="outline"
						class="gap-1.5 text-xs"
						disabled={!isCash}
						title={isCash ? 'Import transactions from a CSV' : 'Coming in Phase 3d'}
						onclick={isCash ? () => (uploadOpen = true) : undefined}
					>
						<Upload size={13} />
						Upload CSV
					</Button>
				</div>
			</Card.Header>
			<Card.Content class="pt-0">
				{#if data.uploads.length === 0}
					<p class="py-4 text-center text-sm text-text-tertiary">No uploads yet.</p>
				{:else}
					<div class="divide-y divide-border">
						{#each data.uploads as upload (upload.id)}
							<div class="flex items-center justify-between gap-4 py-3 text-sm">
								<div class="min-w-0">
									<p class="truncate font-medium text-text-primary">{upload.filename}</p>
									<p class="mt-0.5 text-xs text-text-tertiary">
										{upload.profileName} · {formatUploadRange(
											upload.dateRangeFrom,
											upload.dateRangeTo
										)}
									</p>
									{#if !upload.uploadedByMe}
										<p class="mt-0.5 text-xs text-text-tertiary">
											Uploaded by {upload.uploaderName ?? 'a removed user'}
										</p>
									{/if}
								</div>
								<div class="shrink-0 text-right text-xs text-text-tertiary">
									{#if upload.importedCount > 0}
										<a
											href="/transactions?upload={upload.id}&outcome=inserted"
											class="font-medium text-primary-600 hover:underline"
										>
											{upload.importedCount} imported →
										</a>
									{:else}
										<p class="font-medium text-text-secondary">0 imported</p>
									{/if}
									{#if upload.flaggedCount > 0}
										<!-- Flagged rows are inserted with status 'review', so they are a subset of
										     "imported". The link shows those still waiting for review. -->
										<a
											href="/transactions?filter=review&upload={upload.id}&outcome=inserted"
											class="block text-warning-600 hover:underline"
										>
											{upload.flaggedCount} flagged for review →
										</a>
									{/if}
									{#if upload.updatedCount > 0}
										{#if upload.hasOutcome}
											<a
												href="/transactions?upload={upload.id}&outcome=updated"
												class="block text-primary-600 hover:underline"
											>
												{upload.updatedCount} updated →
											</a>
										{:else}
											<p>{upload.updatedCount} updated</p>
										{/if}
									{/if}
									{#if upload.duplicateCount > 0}
										{#if upload.hasOutcome}
											<a
												href="/transactions?upload={upload.id}&outcome=duplicate"
												class="block hover:text-text-secondary hover:underline"
											>
												{upload.duplicateCount} duplicates skipped →
											</a>
										{:else}
											<p>{upload.duplicateCount} duplicates skipped</p>
										{/if}
									{/if}
									<p title={formatFullDateTime(upload.uploadedAt)}>
										{formatRelativeTime(upload.uploadedAt)}
									</p>
								</div>
							</div>
						{/each}
					</div>
				{/if}
			</Card.Content>
		</Card.Root>
	{/if}

	<!-- Sharing (owner only) -->
	{#if data.isOwner && data.partner}
		<Card.Root class="mb-6 border-border bg-surface">
			<Card.Header class="pb-3">
				<Card.Title class="text-sm font-semibold tracking-widest text-text-tertiary uppercase">
					Sharing
				</Card.Title>
			</Card.Header>
			<Card.Content class="pt-0">
				<div class="flex flex-col gap-2">
					{#each visibilityOptions as option (option.value)}
						{@const active = data.account.visibility === option.value}
						<button
							onclick={() => setVisibility(option.value)}
							disabled={visibilityUpdating}
							class="flex items-start gap-3 rounded-lg border px-4 py-3 text-left transition-colors
							{active ? 'border-primary-300 bg-primary-50' : 'border-border bg-surface hover:bg-surface-raised'}
							{visibilityUpdating ? 'opacity-50' : ''}"
						>
							<div
								class="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2
								{active ? 'border-primary-500' : 'border-border-strong'}"
							>
								{#if active}
									<span class="h-2 w-2 rounded-full bg-primary-500"></span>
								{/if}
							</div>
							<div class="min-w-0 flex-1">
								<div class="flex items-center gap-1.5">
									<option.icon size={13} class="shrink-0 text-text-secondary" />
									<p class="text-sm font-medium text-text-primary">{option.label}</p>
								</div>
								<p class="mt-0.5 text-xs text-text-tertiary">{option.description}</p>
							</div>
						</button>
					{/each}
				</div>
			</Card.Content>
		</Card.Root>
	{:else if !data.isOwner}
		<!-- Sharee note -->
		<Card.Root class="mb-6 border-border bg-surface">
			<Card.Content class="py-4">
				<p class="text-sm text-text-secondary">
					This account is shared with you
					{#if data.account.visibility === 'stats_only'}
						in <span class="font-medium text-text-primary">stats only</span> mode — individual transactions
						are private.
					{:else}
						with <span class="font-medium text-text-primary">full access</span>.
					{/if}
				</p>
			</Card.Content>
		</Card.Root>
	{/if}

	<!-- Joint account: whose money it is (only meaningful with someone else in the workspace) -->
	{#if data.workspaceUsers.length > 1 && (data.isOwner || data.members.some((m) => m.userId === data.currentUserId))}
		<JointAccountCard
			accountId={data.account.id}
			ownerUserId={data.account.ownerUserId}
			currentUserId={data.currentUserId}
			members={data.members}
			workspaceUsers={data.workspaceUsers}
			editable={data.isOwner}
		/>
	{/if}

	<!-- Danger zone (owner only) -->
	{#if data.isOwner}
		<Card.Root class="border-danger-600/20 bg-surface">
			<Card.Header class="pb-3">
				<Card.Title class="text-sm font-semibold tracking-widest text-text-tertiary uppercase">
					Danger zone
				</Card.Title>
			</Card.Header>
			<Card.Content class="pt-0">
				{#if deleteConfirm}
					<p class="mb-3 text-sm text-text-secondary">
						Are you sure? This will permanently delete <strong>{data.account.displayName}</strong>
						and all its data.
					</p>
					<div class="flex gap-2">
						<Button variant="destructive" size="sm" onclick={deleteAccount}>Yes, delete</Button>
						<Button variant="outline" size="sm" onclick={() => (deleteConfirm = false)}>
							Cancel
						</Button>
					</div>
				{:else}
					<div class="flex items-center justify-between">
						<p class="text-sm text-text-secondary">Remove this account and all its transactions.</p>
						<Button
							variant="destructive"
							size="sm"
							class="shrink-0 gap-1.5"
							onclick={() => (deleteConfirm = true)}
						>
							<Trash2 size={13} />
							Delete account
						</Button>
					</div>
				{/if}
			</Card.Content>
		</Card.Root>
	{/if}
</div>

{#if isCash}
	<AddTransactionSheet
		bind:open={addTxOpen}
		accountId={data.account.id}
		currency={data.account.currency}
		categories={data.categories}
		costGroups={data.costGroups}
	/>
	<UploadCsvDialog
		bind:open={uploadOpen}
		accountId={data.account.id}
		accountName={data.account.displayName}
		bankProfileId={data.account.bankProfileId ?? 'default'}
		currency={data.account.currency}
		isFirstUpload={data.uploads.length === 0}
	/>
{/if}

{#if adjustBalanceOpen}
	<AdjustBalanceDialog
		accountId={data.account.id}
		accountName={data.account.displayName}
		currency={data.account.currency}
		currentBalance={data.account.currentBalance}
		onclose={() => (adjustBalanceOpen = false)}
	/>
{/if}

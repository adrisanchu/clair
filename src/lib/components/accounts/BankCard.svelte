<script lang="ts">
	import { formatRelativeTime } from '$lib/datetime';
	import { DropdownMenu } from 'bits-ui';
	import { Upload, EllipsisVertical, Pencil, Trash2, Wallet, FileUp } from '@lucide/svelte';
	import AccountBalance from '$lib/components/accounts/AccountBalance.svelte';
	import BankLogo from '$lib/components/BankLogo.svelte';
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import * as AlertDialog from '$lib/components/ui/alert-dialog';
	import type { Account } from '$lib/types';
	import { prettyProduct } from '$lib/bank-sync';

	interface Props {
		account: Account;
		isDeleting?: boolean;
		onnavigate: () => void;
		onupload: () => void;
		onrename: (newName: string) => void;
		ondelete: () => void;
	}

	let { account, isDeleting = false, onnavigate, onupload, onrename, ondelete }: Props = $props();

	const isCash = $derived(account.accountType === 'cash');

	let isRenaming = $state(false);
	let renameValue = $state('');
	let deleteOpen = $state(false);

	function startRename() {
		isRenaming = true;
		renameValue = account.displayName;
	}

	function submitRename() {
		const trimmed = renameValue.trim();
		isRenaming = false;
		if (trimmed && trimmed !== account.displayName) {
			onrename(trimmed);
		}
	}

	function handleCardClick(e: MouseEvent) {
		// Navigate only when the click didn't originate from an interactive element
		if (!(e.target as HTMLElement).closest('button, input, a, [role="menuitem"]')) {
			onnavigate();
		}
	}

	function formatLastUpload(date: Date | string | null): string {
		return formatRelativeTime(date);
	}

	// Bank sync status line (replaces the old "coming soon" strip).
	const sync = $derived(account.bankSync ?? { state: 'none' as const });

	/** "just now", "12 min ago", "8 h ago", "3 d ago": short enough for the strip. */
	function shortAgo(value: Date | string): string {
		const mins = Math.max(0, Math.round((Date.now() - new Date(value).getTime()) / 60_000));
		if (mins < 1) return 'just now';
		if (mins < 60) return `${mins} min ago`;
		const hours = Math.round(mins / 60);
		if (hours < 24) return `${hours} h ago`;
		return `${Math.round(hours / 24)} d ago`;
	}
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
	class="group block cursor-pointer"
	role="link"
	tabindex="0"
	onclick={handleCardClick}
	onkeydown={(e) => {
		if (e.key === 'Enter') onnavigate();
	}}
>
	<Card.Root
		class="flex h-full flex-col gap-0 border-border bg-surface py-0 shadow-sm transition group-hover:shadow-md {isDeleting
			? 'opacity-50'
			: 'opacity-100'}"
	>
		<Card.Content class="flex-1 p-4">
			<!-- Header row -->
			<div class="mb-4 flex items-start justify-between">
				<div class="flex items-center gap-2.5">
					{#if isCash}
						<div
							class="flex size-9 shrink-0 items-center justify-center rounded-lg bg-surface-sunken text-text-secondary"
						>
							<Wallet size={18} />
						</div>
					{:else}
						<BankLogo
							name={account.displayName}
							bankProfileId={account.bankProfileId ?? undefined}
						/>
					{/if}
					<div class="min-w-0">
						{#if isRenaming}
							<!-- svelte-ignore a11y_autofocus -->
							<input
								type="text"
								bind:value={renameValue}
								onblur={submitRename}
								onkeydown={(e) => {
									if (e.key === 'Enter') submitRename();
									if (e.key === 'Escape') isRenaming = false;
								}}
								class="w-full rounded border border-border bg-surface-sunken px-1.5 py-0.5 text-sm font-medium text-text-primary outline-none focus:ring-2 focus:ring-primary-500/30"
								autofocus
							/>
						{:else}
							<div class="flex items-center gap-1.5">
								<p class="truncate text-sm leading-tight font-medium text-text-primary">
									{account.displayName}
								</p>
								{#if !account.isOwner}
									<span
										class="shrink-0 rounded-sm bg-primary-100 px-1.5 py-0.5 text-[10px] font-medium text-primary-700"
									>
										Shared
									</span>
								{/if}
							</div>
						{/if}
						<p class="mt-0.5 text-xs text-text-tertiary">
							{#if isCash}Cash · {account.currency}{:else}···{account.ibanLast4} · {account.currency}{/if}
						</p>
					</div>
				</div>

				<!-- Status dot + actions menu -->
				<div class="mt-0.5 flex shrink-0 items-center gap-1">
					<span
						class="h-2 w-2 rounded-full {account.status === 'active'
							? 'bg-success-500'
							: 'bg-border-strong'}"
					></span>

					{#if account.isOwner}
						<DropdownMenu.Root>
							<DropdownMenu.Trigger>
								{#snippet child({ props })}
									<button
										{...props}
										class="-mr-0.5 rounded p-0.5 text-text-tertiary transition-colors hover:text-text-secondary"
									>
										<EllipsisVertical size={15} />
									</button>
								{/snippet}
							</DropdownMenu.Trigger>
							<DropdownMenu.Content
								class="z-50 min-w-36 rounded-lg border border-border bg-surface p-1 text-sm shadow-md"
								sideOffset={4}
							>
								<DropdownMenu.Item
									class="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-text-primary outline-none hover:bg-surface-sunken"
									onclick={startRename}
								>
									<Pencil size={13} class="text-text-tertiary" />
									Rename
								</DropdownMenu.Item>
								<DropdownMenu.Separator class="-mx-1 my-1 h-px bg-border" />
								<DropdownMenu.Item
									class="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-danger-600 outline-none hover:bg-danger-50"
									onclick={() => (deleteOpen = true)}
								>
									<Trash2 size={13} />
									Delete
								</DropdownMenu.Item>
							</DropdownMenu.Content>
						</DropdownMenu.Root>
					{/if}
				</div>
			</div>

			<!-- Balance -->
			<AccountBalance
				value={account.currentBalance}
				currency={account.currency}
				balanceEur={account.balanceEur}
				eurPartial={account.eurPartial}
				netInvested={account.netInvested ?? 0}
			/>

			<!-- Stats row -->
			<div class="mt-3 flex items-center gap-3 text-xs text-text-tertiary">
				{#if account.txCount > 0}
					<span>{account.txCount} transactions</span>
					<span>·</span>
				{/if}
				<span>{formatLastUpload(account.lastUploadedAt)}</span>
			</div>
		</Card.Content>

		<!-- Action bar -->
		<div class="flex items-center gap-2 px-4 pt-0 pb-4">
			<Button variant="outline" size="sm" class="flex-1 gap-1.5 text-xs" onclick={onupload}>
				<Upload size={13} />
				Upload CSV
			</Button>
		</div>

		<!-- Status line: how this account gets its data -->
		<div
			class="flex min-h-9 items-center gap-2 rounded-b-xl border-t border-border bg-surface-sunken px-4 py-2 text-xs text-text-tertiary"
		>
			{#if isCash}
				<Pencil size={12} class="shrink-0" aria-hidden="true" />
				<span>Manual account — add & edit transactions by hand</span>
			{:else if sync.state === 'synced' || sync.state === 'attention'}
				<span
					class="size-2 shrink-0 rounded-full ring-[3px] {sync.state === 'synced'
						? 'bg-success-500 ring-success-500/20'
						: 'bg-warning-500 ring-warning-500/20'}"
					aria-hidden="true"
				></span>
				<span class="shrink-0 font-medium text-text-secondary">Bank sync</span>
				<span class="min-w-0 truncate" title={sync.aspspName}>
					· {prettyProduct(sync.product) ?? sync.aspspName}
				</span>
				<span
					class="ml-auto shrink-0 tabular-nums {sync.state === 'attention'
						? 'font-medium text-warning-600'
						: ''}"
				>
					{#if sync.needsReconnect}
						Reconnect
					{:else if sync.state === 'attention' && sync.daysLeft !== null}
						Consent ends in {sync.daysLeft} {sync.daysLeft === 1 ? 'day' : 'days'}
					{:else if sync.lastSyncedAt}
						Synced {shortAgo(sync.lastSyncedAt)}
					{:else}
						Not synced yet
					{/if}
				</span>
			{:else if sync.state === 'available'}
				<span class="size-2 shrink-0 rounded-full border border-border-strong" aria-hidden="true"
				></span>
				<span>Bank sync available</span>
				<span
					class="ml-auto shrink-0 font-medium text-primary-600 transition-colors group-hover:text-primary-700"
					>Connect →</span
				>
			{:else}
				<FileUp size={12} class="shrink-0" aria-hidden="true" />
				<span>Imported from files</span>
			{/if}
		</div>
	</Card.Root>
</div>

<AlertDialog.Root bind:open={deleteOpen}>
	<AlertDialog.Content>
		<AlertDialog.Header>
			<AlertDialog.Title>Delete account?</AlertDialog.Title>
			<AlertDialog.Description>
				This will permanently delete <strong>{account.displayName}</strong> and all its transactions.
				This action cannot be undone.
			</AlertDialog.Description>
		</AlertDialog.Header>
		<AlertDialog.Footer>
			<AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
			<AlertDialog.Action onclick={ondelete}>Delete</AlertDialog.Action>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>

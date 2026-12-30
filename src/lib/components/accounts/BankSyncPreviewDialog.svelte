<script lang="ts">
	import * as Dialog from '$lib/components/ui/dialog';
	import { Button } from '$lib/components/ui/button';
	import Amount from '$lib/components/Amount.svelte';
	import { formatDay } from '$lib/datetime';

	// A dry run of Sync now: the bank's last 90 days, each row with its vendor, merchant category and
	// what the sync would do with it. Nothing is written. Opened from the account's bank sync card.

	type Outcome = 'new' | 'in_clair' | 'update' | 'review' | 'not_imported';
	interface Row {
		bookingDate: string | null;
		valueDate: string | null;
		status: 'posted' | 'pending' | 'not_imported';
		amount: number;
		currency: string;
		description: string;
		notes: string | null;
		counterparty: string | null;
		counterpartyIbanLast4: string | null;
		mcc: string | null;
		mccLabel: string | null;
		bankCode: string | null;
		remittance: string[];
		providerRef: string | null;
		transferCandidate: boolean;
		cardStatement: boolean;
		outcome: Outcome;
		match: { id: string; description: string; date: string } | null;
		replacesReview: boolean;
		skipReason: string | null;
	}
	interface Preview {
		mode: 'recent' | 'history';
		dateFrom: string | null;
		oldest: string | null;
		balance: { amount: number; currency: string; asOf: string | null } | null;
		rows: Row[];
	}

	interface Props {
		open: boolean;
		accountId: string;
		accountName: string;
		currency: string;
		clairBalance: number;
		/** Everything the bank shares instead of the last 90 days. */
		history?: boolean;
		/** The bank still shares its full history (about an hour after the last login). */
		historyWindowOpen: boolean;
		onSync: () => void;
		/** Log in at the bank again, then come back to this preview with the full history. */
		onReconnect: () => void;
	}
	let {
		open = $bindable(),
		history = $bindable(false),
		accountId,
		accountName,
		currency,
		clairBalance,
		historyWindowOpen,
		onSync,
		onReconnect
	}: Props = $props();

	let preview = $state<Preview | null>(null);
	let loading = $state(false);
	let error = $state<string | null>(null);
	let needsFreshLogin = $state(false);
	let filter = $state<'all' | Outcome | 'card'>('all');

	async function load(full: boolean) {
		loading = true;
		error = null;
		needsFreshLogin = false;
		preview = null;
		filter = 'all';
		const res = await fetch(`/api/accounts/${accountId}/sync/preview`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ history: full })
		});
		loading = false;
		if (!res.ok) {
			needsFreshLogin = res.status === 412;
			error = (await res.json().catch(() => null))?.message ?? 'Could not read the bank';
			return;
		}
		preview = await res.json();
	}

	// Each opening (and each switch of range) reads the bank again: the data is never cached.
	$effect(() => {
		if (open) load(history);
	});

	const rows = $derived(preview?.rows ?? []);
	const count = (o: Outcome) => rows.filter((r) => r.outcome === o).length;
	const newTotal = $derived(
		rows.filter((r) => r.outcome === 'new').reduce((s, r) => s + r.amount, 0)
	);
	const cards = $derived(rows.filter((r) => r.cardStatement).length);
	const visible = $derived(
		filter === 'all'
			? rows
			: filter === 'card'
				? rows.filter((r) => r.cardStatement)
				: rows.filter((r) => r.outcome === filter)
	);

	const chips = $derived(
		[
			{ key: 'all', label: 'All', n: rows.length },
			{ key: 'new', label: 'New', n: count('new') },
			{ key: 'in_clair', label: 'Already in Clair', n: count('in_clair') },
			{ key: 'update', label: 'Updates', n: count('update') },
			{ key: 'review', label: 'To review', n: count('review') },
			{ key: 'not_imported', label: 'Not imported', n: count('not_imported') },
			{ key: 'card', label: 'Card statements?', n: cards }
		].filter((c) => c.key === 'all' || c.n > 0) as {
			key: typeof filter;
			label: string;
			n: number;
		}[]
	);

	const outcomeLabel: Record<Outcome, string> = {
		new: 'New',
		in_clair: 'In Clair',
		update: 'Updates a row',
		review: 'To review',
		not_imported: 'Not imported'
	};
	const outcomeClass: Record<Outcome, string> = {
		new: 'bg-primary-100 text-primary-700',
		in_clair: 'bg-surface-sunken text-text-secondary',
		update: 'bg-success-50 text-success-600',
		review: 'bg-warning-50 text-warning-600',
		not_imported: 'bg-surface-sunken text-text-tertiary'
	};
	const shortDay = (d: string | null) => (d ? formatDay(`${d}T00:00:00Z`) : '—');
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="max-w-5xl">
		<Dialog.Header>
			<Dialog.Title>Preview — {accountName}</Dialog.Title>
			<Dialog.Description>
				What a sync would do with {history
					? 'everything the bank shares'
					: "the bank's last 90 days"}. Nothing is saved: it uses the same matching as a real sync,
				so rows already imported from a file show as "In Clair".
			</Dialog.Description>
		</Dialog.Header>

		<div class="flex flex-wrap items-center gap-2">
			<div class="inline-flex rounded-full bg-surface-sunken p-0.5 text-xs font-medium">
				{#each [{ v: false, label: 'Last 90 days' }, { v: true, label: 'Full history' }] as opt (opt.label)}
					<button
						type="button"
						disabled={loading}
						onclick={() => (history = opt.v)}
						class="rounded-full px-3 py-1 transition-colors {history === opt.v
							? 'bg-surface-selected text-text-primary'
							: 'text-text-secondary hover:text-text-primary'}">{opt.label}</button
					>
				{/each}
			</div>
			{#if preview?.mode === 'history'}
				<span class="text-xs text-text-tertiary">
					{preview.oldest
						? `The bank's history goes back to ${shortDay(preview.oldest)}`
						: 'The bank returned no transactions'}
				</span>
			{:else if history && !historyWindowOpen && !loading}
				<span class="text-xs text-text-tertiary">Needs a fresh bank login</span>
			{/if}
		</div>

		{#if loading}
			<p class="py-10 text-center text-sm text-text-tertiary">Reading the bank…</p>
		{:else if error}
			<div class="flex flex-col items-start gap-3 py-6">
				<p
					role="alert"
					class="text-sm {needsFreshLogin ? 'text-text-secondary' : 'text-danger-600'}"
				>
					{error}
				</p>
				{#if needsFreshLogin}
					<Button
						size="sm"
						onclick={() => {
							open = false;
							onReconnect();
						}}>Log in at the bank and show the full history</Button
					>
				{/if}
			</div>
		{:else if preview}
			<div class="flex flex-col gap-4">
				<!-- What the sync would change -->
				<div class="grid gap-3 rounded-lg bg-surface-sunken px-4 py-3 text-sm sm:grid-cols-3">
					<div class="grid gap-0.5">
						<span class="text-xs text-text-tertiary">Would import</span>
						<span class="text-text-primary">
							{count('new')} new rows ·
							<Amount value={newTotal} {currency} size="sm" />
						</span>
					</div>
					<div class="grid gap-0.5">
						<span class="text-xs text-text-tertiary">Bank balance</span>
						{#if preview.balance}
							<Amount
								value={preview.balance.amount}
								currency={preview.balance.currency}
								size="sm"
								colorize={false}
								showSign={false}
							/>
						{:else}
							<span class="text-text-tertiary">Not given by the bank</span>
						{/if}
					</div>
					<div class="grid gap-0.5">
						<span class="text-xs text-text-tertiary">Clair today</span>
						<Amount value={clairBalance} {currency} size="sm" colorize={false} showSign={false} />
						{#if preview.balance && Math.abs(preview.balance.amount - clairBalance) >= 0.005}
							<span class="text-xs text-warning-600">
								Syncing sets Clair to the bank's balance (the opening balance moves to fit). A large
								gap may mean this is a different bank account.
							</span>
						{/if}
					</div>
				</div>

				{#if cards > 0}
					<p
						class="rounded-lg border border-warning-600/40 px-4 py-2.5 text-sm text-text-secondary"
					>
						<span class="font-medium text-warning-600"
							>{cards} {cards === 1 ? 'row looks' : 'rows look'} like a card statement</span
						>
						(the month's card total charged to this account). If that card's purchases are also in Clair,
						from a file or another account, the total would count them twice.
					</p>
				{/if}

				<div class="flex flex-wrap gap-1.5">
					{#each chips as c (c.key)}
						<button
							type="button"
							onclick={() => (filter = c.key)}
							class="rounded-full px-3 py-1 text-xs font-medium transition-colors {filter === c.key
								? 'bg-surface-selected text-text-primary'
								: 'bg-surface-sunken text-text-secondary hover:text-text-primary'}"
						>
							{c.label} <span class="font-mono tabular-nums">{c.n}</span>
						</button>
					{/each}
				</div>

				<div class="max-h-[50vh] overflow-auto rounded-lg border border-border">
					<table class="w-full text-left text-sm">
						<thead class="sticky top-0 bg-surface text-xs text-text-tertiary">
							<tr class="border-b border-border">
								<th class="px-3 py-2 font-medium">Date</th>
								<th class="px-3 py-2 font-medium">Description · vendor</th>
								<th class="px-3 py-2 font-medium">Merchant type</th>
								<th class="px-3 py-2 text-right font-medium">Amount</th>
								<th class="px-3 py-2 font-medium">Sync would</th>
							</tr>
						</thead>
						<tbody>
							{#each visible as r, i (i)}
								<tr class="border-b border-border align-top last:border-0">
									<td class="px-3 py-2 whitespace-nowrap text-text-secondary">
										{shortDay(r.bookingDate)}
										{#if r.valueDate && r.valueDate !== r.bookingDate}
											<span class="block text-xs text-text-tertiary"
												>value {shortDay(r.valueDate)}</span
											>
										{/if}
									</td>
									<td class="min-w-64 px-3 py-2">
										<span class="block font-medium text-text-primary">{r.description}</span>
										{#if r.counterparty}
											<span class="block text-xs text-text-secondary">
												{r.counterparty}{#if r.counterpartyIbanLast4}
													<span class="font-mono"> ··{r.counterpartyIbanLast4}</span>{/if}
											</span>
										{/if}
										{#each r.remittance.slice(1) as line, j (j)}
											<span class="block text-xs text-text-tertiary">{line}</span>
										{/each}
										<span class="mt-1 flex flex-wrap gap-1">
											{#if r.status === 'pending'}
												<span
													class="rounded bg-surface-sunken px-1.5 text-[11px] text-text-secondary"
													>Pending</span
												>
											{/if}
											{#if r.transferCandidate}
												<span
													class="rounded bg-surface-sunken px-1.5 text-[11px] text-text-secondary"
													>Transfer?</span
												>
											{/if}
											{#if r.cardStatement}
												<span class="rounded bg-warning-50 px-1.5 text-[11px] text-warning-600"
													>Card statement?</span
												>
											{/if}
										</span>
									</td>
									<td class="px-3 py-2 text-text-secondary">
										{#if r.mcc}
											{r.mccLabel ?? 'Other'}
											<span class="block font-mono text-xs text-text-tertiary">MCC {r.mcc}</span>
										{:else if r.bankCode}
											<span class="text-xs text-text-tertiary">{r.bankCode}</span>
										{:else}
											<span class="text-text-tertiary">—</span>
										{/if}
									</td>
									<td class="px-3 py-2 text-right whitespace-nowrap">
										<Amount value={r.amount} currency={r.currency} size="sm" />
									</td>
									<td class="px-3 py-2">
										<span
											class="inline-block rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap {outcomeClass[
												r.outcome
											]}">{outcomeLabel[r.outcome]}</span
										>
										{#if r.match}
											<span
												class="mt-1 block max-w-48 truncate text-xs text-text-tertiary"
												title={r.match.description}
												>{shortDay(r.match.date)} · {r.match.description}</span
											>
										{/if}
										{#if r.replacesReview}
											<span class="mt-1 block text-xs text-success-600"
												>Removes its duplicate from review</span
											>
										{/if}
										{#if r.skipReason}
											<span class="mt-1 block text-xs text-text-tertiary">{r.skipReason}</span>
										{/if}
									</td>
								</tr>
							{:else}
								<tr>
									<td colspan="5" class="px-3 py-8 text-center text-text-tertiary"
										>{#if preview.mode === 'history'}
											The bank returned no transactions. Banks share older history only for a few
											minutes after you log in; after that, an account with no movements in the last
											90 days comes back empty.
										{:else}
											No transactions in the last 90 days.
										{/if}</td
									>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
				<p class="text-xs text-text-tertiary">
					Merchant types are the card network's codes (MCC). The bank's own app categories are not
					part of the open banking data, so Clair's AI keeps tagging categories after the sync.
				</p>
			</div>
		{/if}

		<Dialog.Footer>
			<Button variant="outline" onclick={() => (open = false)}>Close</Button>
			{#if preview && !loading && preview.rows.length > 0}
				<Button
					onclick={() => {
						open = false;
						onSync();
					}}
					>{preview.mode === 'history'
						? 'Looks right — import it'
						: 'Looks right — Sync now'}</Button
				>
			{/if}
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

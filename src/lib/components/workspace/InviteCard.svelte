<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import { format } from 'date-fns';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { INVITE_TTL_DAYS } from '$lib/constants/workspaces';

	interface Props {
		isOwner: boolean;
		invites: { id: string; email: string; expiresAt: Date }[];
		seatsTaken: number;
		maxMembers: number;
	}

	let { isOwner, invites, seatsTaken, maxMembers }: Props = $props();

	let email = $state('');
	let sending = $state(false);
	let errorText = $state<string | null>(null);
	let sent = $state<{ email: string; link: string; emailed: string } | null>(null);
	let copied = $state(false);

	const full = $derived(seatsTaken >= maxMembers);

	async function send(event: SubmitEvent) {
		event.preventDefault();
		if (sending) return;
		sending = true;
		errorText = null;
		try {
			const res = await fetch('/api/workspaces/invites', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ email })
			});
			const body = await res.json().catch(() => null);
			if (!res.ok) {
				errorText = body?.message ?? "Couldn't create the invite";
				return;
			}
			sent = { email: body.invite.email, link: body.link, emailed: body.emailed };
			copied = false;
			email = '';
			await invalidateAll();
		} finally {
			sending = false;
		}
	}

	async function copy() {
		if (!sent) return;
		await navigator.clipboard.writeText(sent.link);
		copied = true;
	}

	async function revoke(id: string) {
		const res = await fetch(`/api/workspaces/invites/${id}`, { method: 'DELETE' });
		if (!res.ok) {
			toast.error("Couldn't revoke the invite");
			return;
		}
		if (sent && invites.find((i) => i.id === id)?.email === sent.email) sent = null;
		toast.success('Invite revoked');
		await invalidateAll();
	}
</script>

<section
	aria-labelledby="ws-invite"
	class="flex flex-col gap-4 rounded-xl border border-border bg-surface p-5 sm:p-6"
>
	<h2 id="ws-invite" class="text-base font-semibold text-text-primary">Invite</h2>

	{#if !isOwner}
		<p class="text-sm text-text-secondary">Only an owner can invite people.</p>
	{:else if full}
		<p class="rounded-lg bg-surface-sunken px-3.5 py-3 text-sm text-text-secondary">
			This workspace has {seatsTaken} of {maxMembers} members, pending invites included. Remove someone
			or revoke a pending invite to invite again.
		</p>
	{:else}
		<form class="flex flex-col gap-2 sm:flex-row" onsubmit={send}>
			<Label for="invite-email" class="sr-only">Email</Label>
			<Input
				id="invite-email"
				type="email"
				bind:value={email}
				placeholder="name@example.com"
				autocomplete="off"
				required
				disabled={sending}
				class="h-10 flex-1"
			/>
			<Button type="submit" class="h-10" disabled={sending || !email.trim()}>
				{sending ? 'Sending…' : 'Send invite'}
			</Button>
		</form>
		{#if errorText}
			<p role="alert" class="text-sm text-danger-600">{errorText}</p>
		{/if}
		<p class="text-sm text-text-secondary">
			We email a join link valid for {INVITE_TTL_DAYS} days. You can also copy it and send it yourself.
		</p>
	{/if}

	{#if sent}
		<div class="flex flex-col gap-2 rounded-lg bg-success-50 p-3.5" role="status">
			<span class="text-sm font-semibold text-success-600">
				{#if sent.emailed === 'sent'}
					Invite sent to {sent.email}
				{:else if sent.emailed === 'not_configured'}
					Invite created for {sent.email}. Email isn't set up here, so share the link yourself.
				{:else}
					Invite created for {sent.email}, but the email failed. Share the link yourself.
				{/if}
			</span>
			<div class="flex gap-2">
				<code
					class="flex h-9 min-w-0 flex-1 items-center truncate rounded-md border border-border bg-surface px-3 font-mono text-xs text-text-primary"
					>{sent.link}</code
				>
				<Button variant="outline" size="sm" class="h-9" onclick={copy}>
					{copied ? 'Copied' : 'Copy link'}
				</Button>
			</div>
			<span class="text-xs text-text-secondary"
				>Shown once: Clair only keeps a fingerprint of it.</span
			>
		</div>
	{/if}

	{#if isOwner}
		<div class="flex flex-col">
			<div class="pb-2 text-[11px] font-semibold tracking-wider text-text-secondary uppercase">
				Pending
			</div>
			{#each invites as i (i.id)}
				<div class="flex items-center gap-3 border-t border-border py-3">
					<span class="min-w-0 flex-1 truncate text-sm text-text-primary">{i.email}</span>
					<span class="font-mono text-xs text-text-secondary">
						expires {format(new Date(i.expiresAt), 'd MMM')}
					</span>
					<Button variant="outline" size="sm" onclick={() => revoke(i.id)}>Revoke</Button>
				</div>
			{:else}
				<p class="border-t border-border py-3 text-sm text-text-secondary">No pending invites.</p>
			{/each}
		</div>
	{/if}
</section>

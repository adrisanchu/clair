<script lang="ts">
	import { goto, invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { toast } from 'svelte-sonner';
	import { format } from 'date-fns';
	import * as AlertDialog from '$lib/components/ui/alert-dialog';
	import { Button } from '$lib/components/ui/button';
	import { cn } from '$lib/utils.js';
	import type { WorkspaceRole } from '$lib/constants/workspaces';

	interface Member {
		userId: string;
		name: string;
		email: string;
		role: WorkspaceRole;
		joinedAt: Date;
	}

	interface Props {
		workspaceId: string;
		workspaceName: string;
		members: Member[];
		currentUserId: string;
		isOwner: boolean;
		maxMembers: number;
	}

	let { workspaceId, workspaceName, members, currentUserId, isOwner, maxMembers }: Props = $props();

	let pending = $state<Member | null>(null);
	let busy = $state(false);
	let blocked = $state<string | null>(null);

	const initials = (name: string) =>
		name
			.split(/\s+/)
			.map((p) => p[0])
			.slice(0, 2)
			.join('')
			.toUpperCase();

	function canRemove(m: Member) {
		return m.userId === currentUserId || (isOwner && m.role !== 'owner');
	}

	async function confirmRemove() {
		if (!pending || busy) return;
		const target = pending;
		const leaving = target.userId === currentUserId;
		busy = true;
		blocked = null;
		try {
			const res = await fetch(`/api/workspaces/${workspaceId}/members/${target.userId}`, {
				method: 'DELETE'
			});
			if (!res.ok) {
				blocked = (await res.json().catch(() => null))?.message ?? "Couldn't remove";
				return;
			}
			if (leaving) {
				toast.success(`You left ${workspaceName}`);
				await goto(resolve('/dashboard'), { invalidateAll: true });
			} else {
				toast.success(`${target.name} was removed`);
				await invalidateAll();
			}
		} finally {
			busy = false;
			pending = null;
		}
	}
</script>

<section
	aria-labelledby="ws-members"
	class="flex flex-col gap-3 rounded-xl border border-border bg-surface p-5 sm:p-6"
>
	<div class="flex items-baseline justify-between">
		<h2 id="ws-members" class="text-base font-semibold text-text-primary">Members</h2>
		<span class="font-mono text-xs text-text-secondary">{members.length} of {maxMembers}</span>
	</div>
	<ul class="flex flex-col">
		{#each members as m (m.userId)}
			<li class="flex flex-wrap items-center gap-3 border-t border-border py-3.5 sm:flex-nowrap">
				<span
					class="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary-100 text-xs font-semibold text-primary-700"
					aria-hidden="true">{initials(m.name)}</span
				>
				<span class="grid min-w-0 flex-1 leading-snug">
					<span class="truncate text-sm font-semibold text-text-primary">
						{m.name}
						{#if m.userId === currentUserId}<span class="font-normal text-text-secondary"
								>(you)</span
							>{/if}
					</span>
					<span class="truncate text-sm text-text-secondary">{m.email}</span>
				</span>
				<span
					class={cn(
						'rounded-full px-2.5 py-0.5 text-xs font-semibold',
						m.role === 'owner'
							? 'bg-primary-50 text-primary-600'
							: 'bg-surface-sunken text-text-secondary'
					)}>{m.role === 'owner' ? 'Owner' : 'Member'}</span
				>
				<span class="hidden w-24 text-right font-mono text-xs text-text-secondary sm:block">
					{format(new Date(m.joinedAt), 'd MMM yyyy')}
				</span>
				<span class="flex w-20 justify-end">
					{#if canRemove(m)}
						<Button
							variant="outline"
							size="sm"
							class="border-danger-200 text-danger-600 hover:bg-danger-50 hover:text-danger-600"
							onclick={() => {
								blocked = null;
								pending = m;
							}}
						>
							{m.userId === currentUserId ? 'Leave' : 'Remove'}
						</Button>
					{/if}
				</span>
			</li>
		{/each}
	</ul>
	{#if blocked}
		<p role="alert" class="rounded-lg bg-danger-50 px-3.5 py-3 text-sm text-danger-600">
			{blocked}
		</p>
	{/if}
</section>

<AlertDialog.Root
	open={pending !== null}
	onOpenChange={(open) => {
		if (!open && !busy) pending = null;
	}}
>
	<AlertDialog.Content>
		<AlertDialog.Header>
			<AlertDialog.Title>
				{pending?.userId === currentUserId
					? `Leave ${workspaceName}?`
					: `Remove ${pending?.name} from ${workspaceName}?`}
			</AlertDialog.Title>
			<AlertDialog.Description>
				{pending?.userId === currentUserId
					? "You'll lose access to its accounts and insights until someone invites you again."
					: 'They lose access to its accounts and insights. Joint accounts drop them and split equally among who is left.'}
			</AlertDialog.Description>
		</AlertDialog.Header>
		<AlertDialog.Footer>
			<AlertDialog.Cancel disabled={busy}>Cancel</AlertDialog.Cancel>
			<AlertDialog.Action onclick={confirmRemove} disabled={busy}>
				{pending?.userId === currentUserId ? 'Leave' : 'Remove'}
			</AlertDialog.Action>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>

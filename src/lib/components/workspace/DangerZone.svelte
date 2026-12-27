<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { toast } from 'svelte-sonner';
	import * as AlertDialog from '$lib/components/ui/alert-dialog';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';

	interface Props {
		workspace: { id: string; name: string };
		accountCount: number;
		workspaceCount: number;
	}

	let { workspace, accountCount, workspaceCount }: Props = $props();

	let open = $state(false);
	let typed = $state('');
	let busy = $state(false);

	const reason = $derived(
		accountCount > 0
			? `Blocked: ${accountCount} bank ${accountCount === 1 ? 'account still belongs' : 'accounts still belong'} to ${workspace.name}, deleted ones included.`
			: workspaceCount < 2
				? "Blocked: it's your only workspace. Create another one first."
				: null
	);

	async function confirmDelete() {
		if (typed !== workspace.name || busy) return;
		busy = true;
		try {
			const res = await fetch(`/api/workspaces/${workspace.id}`, { method: 'DELETE' });
			if (!res.ok) {
				toast.error((await res.json().catch(() => null))?.message ?? "Couldn't delete");
				return;
			}
			toast.success(`${workspace.name} was deleted`);
			open = false;
			await goto(resolve('/dashboard'), { invalidateAll: true });
		} finally {
			busy = false;
		}
	}
</script>

<section
	aria-labelledby="ws-danger"
	class="flex flex-col gap-3 rounded-xl border border-danger-200 bg-surface p-5 sm:p-6"
>
	<h2 id="ws-danger" class="text-base font-semibold text-danger-600">Danger zone</h2>
	<div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
		<p class="text-sm text-text-secondary sm:max-w-md">
			Delete this workspace with its categories, cost groups and invites. Only possible once it
			holds no bank accounts and you have another workspace to land on.
		</p>
		<Button
			variant="outline"
			class="border-danger-200 text-danger-600 hover:bg-danger-50 hover:text-danger-600"
			disabled={reason !== null}
			onclick={() => {
				typed = '';
				open = true;
			}}
		>
			Delete workspace
		</Button>
	</div>
	{#if reason}
		<p class="text-xs text-text-secondary">{reason}</p>
	{/if}
</section>

<AlertDialog.Root bind:open>
	<AlertDialog.Content>
		<AlertDialog.Header>
			<AlertDialog.Title>Delete {workspace.name}?</AlertDialog.Title>
			<AlertDialog.Description>
				Its categories, cost groups and pending invites go too, and every member loses it. This
				can't be undone.
			</AlertDialog.Description>
		</AlertDialog.Header>
		<div class="flex flex-col gap-1.5">
			<Label for="confirm-ws-name">Type <strong>{workspace.name}</strong> to confirm</Label>
			<Input id="confirm-ws-name" bind:value={typed} autocomplete="off" />
		</div>
		<AlertDialog.Footer>
			<AlertDialog.Cancel disabled={busy}>Cancel</AlertDialog.Cancel>
			<Button
				variant="destructive"
				disabled={typed !== workspace.name || busy}
				onclick={confirmDelete}
			>
				{busy ? 'Deleting…' : 'Delete workspace'}
			</Button>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>

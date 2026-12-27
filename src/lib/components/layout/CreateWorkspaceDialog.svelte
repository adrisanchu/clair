<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { toast } from 'svelte-sonner';
	import * as Dialog from '$lib/components/ui/dialog';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { MAX_WORKSPACE_NAME_LENGTH } from '$lib/constants/workspaces';

	interface Props {
		open: boolean;
	}

	let { open = $bindable() }: Props = $props();

	let name = $state('');
	let saving = $state(false);
	let errorText = $state<string | null>(null);

	const valid = $derived(name.trim().length > 0 && name.trim().length <= MAX_WORKSPACE_NAME_LENGTH);

	function handleOpenChange(next: boolean) {
		if (!next) {
			name = '';
			errorText = null;
		}
	}

	async function create(event: SubmitEvent) {
		event.preventDefault();
		if (!valid || saving) return;
		saving = true;
		errorText = null;
		try {
			const res = await fetch('/api/workspaces', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ name })
			});
			if (!res.ok) {
				const body = await res.json().catch(() => null);
				errorText = body?.message ?? "Couldn't create the workspace";
				return;
			}
			const created = await res.json();
			open = false;
			handleOpenChange(false);
			toast.success(`${created.name} is ready`);
			await goto(resolve('/dashboard'), { invalidateAll: true });
		} finally {
			saving = false;
		}
	}
</script>

<Dialog.Root bind:open onOpenChange={handleOpenChange}>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>Create workspace</Dialog.Title>
			<Dialog.Description>
				A workspace has its own accounts, categories and members. You'll be its owner, and it starts
				with the default categories.
			</Dialog.Description>
		</Dialog.Header>
		<form class="flex flex-col gap-4" onsubmit={create}>
			<div class="flex flex-col gap-1.5">
				<Label for="workspace-name">Name</Label>
				<Input
					id="workspace-name"
					bind:value={name}
					maxlength={MAX_WORKSPACE_NAME_LENGTH}
					placeholder="Business"
					autocomplete="off"
				/>
				{#if errorText}
					<p class="text-xs text-danger-600" role="alert">{errorText}</p>
				{/if}
			</div>
			<Dialog.Footer>
				<Button type="button" variant="outline" onclick={() => (open = false)}>Cancel</Button>
				<Button type="submit" disabled={!valid || saving}>
					{saving ? 'Creating…' : 'Create and switch'}
				</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>

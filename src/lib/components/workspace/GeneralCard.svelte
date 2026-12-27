<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { toast } from 'svelte-sonner';
	import { format } from 'date-fns';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { MAX_WORKSPACE_NAME_LENGTH } from '$lib/constants/workspaces';

	interface Props {
		workspace: { id: string; name: string; createdAt: Date | null };
		isOwner: boolean;
	}

	let { workspace, isOwner }: Props = $props();

	let name = $state('');
	let saving = $state(false);
	$effect.pre(() => {
		name = workspace.name;
	});

	const dirty = $derived(name.trim() !== workspace.name && name.trim().length > 0);

	async function save(event: SubmitEvent) {
		event.preventDefault();
		if (!dirty || saving) return;
		saving = true;
		try {
			const res = await fetch(`/api/workspaces/${workspace.id}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ name })
			});
			if (!res.ok) {
				toast.error((await res.json().catch(() => null))?.message ?? "Couldn't rename");
				return;
			}
			toast.success('Workspace renamed');
			await invalidateAll();
		} finally {
			saving = false;
		}
	}
</script>

<section
	aria-labelledby="ws-general"
	class="flex flex-col gap-4 rounded-xl border border-border bg-surface p-5 sm:p-6"
>
	<h2 id="ws-general" class="text-base font-semibold text-text-primary">General</h2>
	<form class="grid gap-4 sm:grid-cols-2" onsubmit={save}>
		<div class="flex flex-col gap-1.5">
			<Label for="ws-name">Name</Label>
			<div class="flex gap-2">
				<Input
					id="ws-name"
					bind:value={name}
					maxlength={MAX_WORKSPACE_NAME_LENGTH}
					disabled={!isOwner || saving}
				/>
				{#if isOwner && dirty}
					<Button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save'}</Button>
				{/if}
			</div>
		</div>
		<div class="flex flex-col gap-1.5">
			<span class="text-sm font-medium text-text-primary">Created</span>
			<span class="flex h-9 items-center font-mono text-sm text-text-secondary">
				{workspace.createdAt ? format(new Date(workspace.createdAt), 'd MMM yyyy') : '—'}
			</span>
		</div>
	</form>
	<p class="text-sm text-text-secondary">
		Categories, cost groups and link rules belong to this workspace. Edit them in
		<a href={resolve('/settings')} class="font-medium text-primary-600 hover:underline">Settings</a
		>.
	</p>
</section>

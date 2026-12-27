<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { toast } from 'svelte-sonner';
	import { setMode, userPrefersMode } from 'mode-watcher';
	import {
		Check,
		ChevronsUpDown,
		CircleUser,
		LogOut,
		Monitor,
		Moon,
		Palette,
		CirclePlus,
		Sun,
		Users
	} from '@lucide/svelte';
	import { authClient } from '$lib/auth-client';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
	import * as Sidebar from '$lib/components/ui/sidebar';
	import { cn } from '$lib/utils.js';
	import CreateWorkspaceDialog from './CreateWorkspaceDialog.svelte';
	import type { WorkspaceRole } from '$lib/constants/workspaces';

	interface WorkspaceItem {
		id: string;
		name: string;
		role: WorkspaceRole;
		memberCount: number;
	}

	interface Props {
		user: { name: string; email: string };
		workspace: { id: string; name: string; role: WorkspaceRole } | null;
		workspaces: WorkspaceItem[];
	}

	let { user, workspace, workspaces }: Props = $props();

	const sidebar = Sidebar.useSidebar();
	let createOpen = $state(false);
	let switching = $state(false);

	const current = $derived(workspaces.find((w) => w.id === workspace?.id) ?? null);
	const roleLabel = (role: WorkspaceRole) => (role === 'owner' ? 'Owner' : 'Member');
	const membersLabel = (n: number) => `${n} ${n === 1 ? 'member' : 'members'}`;
	const initial = (name: string) => name.trim().charAt(0).toUpperCase() || '?';

	const themes = [
		{ value: 'light', label: 'Light', Icon: Sun },
		{ value: 'dark', label: 'Dark', Icon: Moon },
		{ value: 'system', label: 'System', Icon: Monitor }
	] as const;

	async function switchTo(id: string) {
		if (id === workspace?.id || switching) return;
		switching = true;
		try {
			const res = await fetch('/api/workspaces/active', {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ workspaceId: id })
			});
			if (!res.ok) throw new Error(await res.text());
			if (sidebar.isMobile) sidebar.setOpenMobile(false);
			await goto(resolve('/dashboard'), { invalidateAll: true });
		} catch {
			toast.error("Couldn't switch workspace");
		} finally {
			switching = false;
		}
	}

	async function handleSignOut() {
		await authClient.signOut();
		await goto(resolve('/login'));
	}

	function navigate() {
		if (sidebar.isMobile) sidebar.setOpenMobile(false);
	}
</script>

<DropdownMenu.Root>
	<DropdownMenu.Trigger>
		{#snippet child({ props })}
			<Sidebar.MenuButton
				{...props}
				size="lg"
				tooltipContent={workspace?.name ?? 'No workspace'}
				class="gap-3 data-[state=open]:bg-surface-sunken"
			>
				<span
					class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary-500 text-sm font-bold text-white"
					aria-hidden="true"
				>
					{initial(workspace?.name ?? '?')}
				</span>
				<span class="grid min-w-0 flex-1 text-left text-sm leading-tight">
					<span class="truncate font-semibold">{workspace?.name ?? 'No workspace'}</span>
					<span class="truncate text-xs text-text-secondary">
						{user.name}{workspace ? ` · ${roleLabel(workspace.role)}` : ''}
					</span>
				</span>
				<ChevronsUpDown class="ml-auto size-4 text-text-tertiary" />
			</Sidebar.MenuButton>
		{/snippet}
	</DropdownMenu.Trigger>

	<DropdownMenu.Content
		side={sidebar.isMobile ? 'bottom' : sidebar.state === 'collapsed' ? 'right' : 'top'}
		align="start"
		sideOffset={6}
		class="w-72 rounded-xl border border-border bg-surface p-1.5 text-text-primary shadow-lg ring-0"
	>
		<DropdownMenu.Label
			class="px-2.5 pt-2 pb-1 text-[11px] font-semibold tracking-wider text-text-secondary uppercase"
		>
			Workspace
		</DropdownMenu.Label>

		{#if current}
			<DropdownMenu.Sub>
				<DropdownMenu.SubTrigger
					class="min-h-11 rounded-lg px-2.5 focus:bg-surface-sunken data-open:bg-surface-sunken"
				>
					<span class="grid min-w-0 flex-1 leading-tight">
						<span class="truncate text-sm font-semibold">{current.name}</span>
						<span class="truncate text-xs text-text-secondary">
							{roleLabel(current.role)} · {membersLabel(current.memberCount)}
						</span>
					</span>
				</DropdownMenu.SubTrigger>
				<DropdownMenu.SubContent
					class="w-60 rounded-xl border border-border bg-surface p-1.5 text-text-primary shadow-lg ring-0"
				>
					{#each workspaces as w (w.id)}
						{@const active = w.id === workspace?.id}
						<DropdownMenu.Item
							class="min-h-11 gap-2.5 rounded-lg px-2.5 focus:bg-surface-sunken"
							disabled={switching}
							onSelect={() => switchTo(w.id)}
						>
							<span
								class={cn(
									'flex size-6 shrink-0 items-center justify-center rounded-md text-[11px] font-bold',
									active ? 'bg-primary-500 text-white' : 'bg-surface-sunken text-text-secondary'
								)}
								aria-hidden="true"
							>
								{initial(w.name)}
							</span>
							<span class="grid min-w-0 flex-1 leading-tight">
								<span class="truncate text-sm font-medium">{w.name}</span>
								<span class="truncate text-xs text-text-secondary">
									{roleLabel(w.role)} · {membersLabel(w.memberCount)}
								</span>
							</span>
							{#if active}
								<Check class="size-4 text-primary-600" aria-label="Current workspace" />
							{/if}
						</DropdownMenu.Item>
					{/each}
					<DropdownMenu.Separator class="mx-1 my-1.5 bg-border" />
					<DropdownMenu.Item
						class="gap-2.5 rounded-lg px-2.5 py-2 focus:bg-surface-sunken"
						onSelect={() => (createOpen = true)}
					>
						<CirclePlus class="size-4 text-text-secondary" />
						Create workspace
					</DropdownMenu.Item>
				</DropdownMenu.SubContent>
			</DropdownMenu.Sub>

			<DropdownMenu.Item class="gap-2.5 rounded-lg px-2.5 py-2 focus:bg-surface-sunken">
				{#snippet child({ props })}
					<a href={resolve('/workspace')} {...props} onclick={navigate}>
						<Users class="size-4 text-text-secondary" />
						<span class="flex-1">Manage workspace</span>
						<span class="font-mono text-xs text-text-secondary">{current.memberCount}</span>
					</a>
				{/snippet}
			</DropdownMenu.Item>
		{:else}
			<DropdownMenu.Item
				class="gap-2.5 rounded-lg px-2.5 py-2 focus:bg-surface-sunken"
				onSelect={() => (createOpen = true)}
			>
				<CirclePlus class="size-4 text-text-secondary" />
				Create workspace
			</DropdownMenu.Item>
		{/if}

		<DropdownMenu.Separator class="mx-1 my-1.5 bg-border" />

		<DropdownMenu.Label
			class="px-2.5 pt-2 pb-1 text-[11px] font-semibold tracking-wider text-text-secondary uppercase"
		>
			Account
		</DropdownMenu.Label>
		<div class="px-2.5 pt-0.5 pb-2 leading-snug">
			<div class="truncate text-sm font-semibold">{user.name}</div>
			<div class="truncate text-xs text-text-secondary">{user.email}</div>
		</div>
		<DropdownMenu.Item class="gap-2.5 rounded-lg px-2.5 py-2 focus:bg-surface-sunken">
			{#snippet child({ props })}
				<a href={resolve('/account')} {...props} onclick={navigate}>
					<CircleUser class="size-4 text-text-secondary" />
					Account settings
				</a>
			{/snippet}
		</DropdownMenu.Item>
		<div class="flex items-center gap-2.5 px-2.5 py-1.5 text-sm">
			<Palette class="size-4 text-text-secondary" aria-hidden="true" />
			<span id="switcher-theme" class="flex-1">Theme</span>
			<div
				role="group"
				aria-labelledby="switcher-theme"
				class="flex items-center gap-0.5 rounded-lg bg-surface-sunken p-0.5"
			>
				{#each themes as t (t.value)}
					{@const on = userPrefersMode.current === t.value}
					<button
						type="button"
						aria-pressed={on}
						aria-label={t.label}
						title={t.label}
						onclick={() => setMode(t.value)}
						class={cn(
							'flex h-6 w-7 items-center justify-center rounded-md transition-colors',
							on
								? 'bg-surface-selected text-text-primary shadow-sm'
								: 'text-text-tertiary hover:text-text-secondary'
						)}
					>
						<t.Icon size={14} />
					</button>
				{/each}
			</div>
		</div>

		<DropdownMenu.Separator class="mx-1 my-1.5 bg-border" />
		<DropdownMenu.Item
			class="gap-2.5 rounded-lg px-2.5 py-2 focus:bg-surface-sunken"
			onSelect={handleSignOut}
		>
			<LogOut class="size-4 text-text-secondary" />
			Sign out
		</DropdownMenu.Item>
	</DropdownMenu.Content>
</DropdownMenu.Root>

<CreateWorkspaceDialog bind:open={createOpen} />

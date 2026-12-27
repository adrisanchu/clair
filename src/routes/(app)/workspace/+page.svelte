<script lang="ts">
	import type { PageData } from './$types';
	import GeneralCard from '$lib/components/workspace/GeneralCard.svelte';
	import MembersCard from '$lib/components/workspace/MembersCard.svelte';
	import InviteCard from '$lib/components/workspace/InviteCard.svelte';
	import DangerZone from '$lib/components/workspace/DangerZone.svelte';

	let { data }: { data: PageData } = $props();

	const initial = $derived(data.workspace.name.trim().charAt(0).toUpperCase() || '?');
</script>

<svelte:head>
	<title>{data.workspace.name} · Clair</title>
</svelte:head>

<div class="flex max-w-3xl flex-col gap-5 px-4 py-6 md:px-8 md:py-8">
	<header class="mb-1 flex items-center gap-4">
		<div
			class="flex size-12 shrink-0 items-center justify-center rounded-xl bg-primary-500 text-xl font-bold text-white"
			aria-hidden="true"
		>
			{initial}
		</div>
		<div class="min-w-0">
			<h1 class="truncate text-2xl font-semibold tracking-tight text-text-primary">
				{data.workspace.name}
			</h1>
			<p class="text-xs font-semibold tracking-widest text-text-secondary uppercase">
				Workspace · {data.isOwner ? 'Owner' : 'Member'}
			</p>
		</div>
	</header>

	<GeneralCard workspace={data.workspace} isOwner={data.isOwner} />
	<MembersCard
		workspaceId={data.workspace.id}
		workspaceName={data.workspace.name}
		members={data.members}
		currentUserId={data.currentUserId}
		isOwner={data.isOwner}
		maxMembers={data.maxMembers}
	/>
	<InviteCard
		isOwner={data.isOwner}
		invites={data.invites}
		seatsTaken={data.members.length + data.invites.length}
		maxMembers={data.maxMembers}
	/>
	{#if data.isOwner}
		<DangerZone
			workspace={data.workspace}
			accountCount={data.accountCount}
			workspaceCount={data.workspaceCount}
		/>
	{/if}
</div>

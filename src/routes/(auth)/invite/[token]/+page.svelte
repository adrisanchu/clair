<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import type { ActionData, PageData } from './$types';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { MIN_PASSWORD_LENGTH } from '$lib/constants/auth';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	let loading = $state(false);

	const loginHref = $derived(`${resolve('/login')}?next=${encodeURIComponent(page.url.pathname)}`);

	const submitting = () => {
		loading = true;
		return async ({ update }: { update: () => Promise<void> }) => {
			await update();
			loading = false;
		};
	};
</script>

<svelte:head>
	<title>Join a workspace · Clair</title>
</svelte:head>

<div class="flex min-h-screen flex-col items-center justify-center bg-primary-50 px-4 py-12">
	<div class="w-full max-w-sm">
		<div
			class="flex flex-col gap-6 rounded-2xl border border-border bg-surface px-8 py-10 shadow-sm"
		>
			<div class="flex items-center gap-2.5">
				<div class="h-6 w-6 rounded bg-primary-500"></div>
				<span class="text-xl font-semibold tracking-tight text-primary-600">Clair</span>
			</div>

			{#if data.state !== 'valid' || !data.invite}
				<div class="flex flex-col gap-2">
					<h1 class="text-2xl font-semibold text-text-primary">
						{data.state === 'used'
							? 'This invite was already used'
							: data.state === 'expired'
								? 'This invite has expired'
								: "This invite link doesn't work"}
					</h1>
					<p class="text-sm leading-relaxed text-text-secondary">
						{data.state === 'missing'
							? 'It may be incomplete, or the invite was revoked.'
							: 'Invite links work once and for a few days.'}
						Ask whoever invited you for a new one.
					</p>
				</div>
				<a href={resolve('/login')} class="text-sm font-medium text-primary-600 hover:underline">
					Go to sign in
				</a>
			{:else}
				<div class="flex flex-col gap-1.5">
					<h1 class="text-2xl font-semibold text-text-primary">Join {data.invite.workspaceName}</h1>
					<p class="text-sm leading-relaxed text-text-secondary">
						{data.invite.inviterName} invited
						<strong class="font-semibold text-text-primary">{data.invite.email}</strong>
						to share accounts and insights in Clair.
					</p>
				</div>

				{#if data.signedInAs && data.emailMatches}
					<form method="POST" action="?/join" use:enhance={submitting} class="flex flex-col gap-4">
						<p class="rounded-lg bg-surface-sunken px-3 py-2.5 text-sm text-text-secondary">
							Signed in as {data.signedInAs}. You keep your other workspaces and can switch from the
							sidebar.
						</p>
						{#if form?.message}
							<p class="rounded-lg bg-danger-50 px-3 py-2.5 text-sm text-danger-600" role="alert">
								{form.message}
							</p>
						{/if}
						<Button type="submit" class="h-11 w-full" disabled={loading}>
							{loading ? 'Joining…' : `Join ${data.invite.workspaceName}`}
						</Button>
					</form>
				{:else if data.signedInAs}
					<form
						method="POST"
						action="?/signOut"
						use:enhance={submitting}
						class="flex flex-col gap-4"
					>
						<p class="rounded-lg bg-danger-50 px-3 py-2.5 text-sm text-danger-600">
							You're signed in as {data.signedInAs}, but this invite is for {data.invite.email}.
							Sign out and open the link again.
						</p>
						<Button type="submit" variant="outline" class="h-11 w-full" disabled={loading}>
							Sign out
						</Button>
					</form>
				{:else}
					<form
						method="POST"
						action="?/register"
						use:enhance={submitting}
						class="flex flex-col gap-4"
					>
						<div class="flex flex-col gap-1.5">
							<Label for="name" class="text-sm text-text-primary">Your name</Label>
							<Input
								id="name"
								name="name"
								autocomplete="name"
								required
								disabled={loading}
								class="h-11"
							/>
						</div>
						<div class="flex flex-col gap-1.5">
							<Label for="password" class="text-sm text-text-primary">Choose a password</Label>
							<Input
								id="password"
								name="password"
								type="password"
								autocomplete="new-password"
								minlength={MIN_PASSWORD_LENGTH}
								placeholder="{MIN_PASSWORD_LENGTH} characters or more"
								required
								disabled={loading}
								class="h-11"
							/>
						</div>
						{#if form?.message}
							<p class="rounded-lg bg-danger-50 px-3 py-2.5 text-sm text-danger-600" role="alert">
								{form.message}
							</p>
						{/if}
						<Button type="submit" class="h-11 w-full" disabled={loading}>
							{loading ? 'Creating your account…' : 'Create account and join'}
						</Button>
						<p class="text-center text-sm text-text-secondary">
							Already use Clair?
							<!-- loginHref is resolve('/login') plus ?next= -->
							<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
							<a href={loginHref} class="font-medium text-primary-600 hover:underline">
								Log in to join
							</a>
						</p>
					</form>
				{/if}
			{/if}
		</div>
	</div>
</div>

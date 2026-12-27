<script lang="ts">
	import { enhance } from '$app/forms';
	import { toast } from 'svelte-sonner';
	import { Laptop, Smartphone } from '@lucide/svelte';
	import type { SubmitFunction } from '@sveltejs/kit';
	import type { ActionData, PageData } from './$types';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import AppearanceSettings from '$lib/components/account/AppearanceSettings.svelte';
	import BankSyncSettings from '$lib/components/account/BankSyncSettings.svelte';
	import { formatRelativeTime } from '$lib/datetime';
	import { MIN_PASSWORD_LENGTH } from '$lib/constants/auth';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	let busy = $state<string | null>(null);

	const initials = $derived(
		data.profile.name
			.split(/\s+/)
			.map((p) => p[0])
			.slice(0, 2)
			.join('')
			.toUpperCase()
	);
	const others = $derived(data.sessions.filter((s) => !s.current).length);

	// One enhance factory per form: a toast on success, the form reset for the password.
	function submit(name: string, success: string, reset = false): SubmitFunction {
		return () => {
			busy = name;
			return async ({ result, update }) => {
				await update({ reset });
				busy = null;
				if (result.type === 'success') toast.success(success);
			};
		};
	}
</script>

<svelte:head>
	<title>Your account · Clair</title>
</svelte:head>

<div class="flex max-w-3xl flex-col gap-5 px-4 py-6 md:px-8 md:py-8">
	<header class="mb-1 flex items-center gap-4">
		<div
			class="flex size-12 shrink-0 items-center justify-center rounded-full bg-primary-100 text-base font-semibold text-primary-700"
			aria-hidden="true"
		>
			{initials}
		</div>
		<div>
			<h1 class="text-2xl font-semibold tracking-tight text-text-primary">Your account</h1>
			<p class="text-xs font-semibold tracking-widest text-text-secondary uppercase">
				Personal · every workspace
			</p>
		</div>
	</header>

	<section
		aria-labelledby="acc-profile"
		class="flex flex-col gap-4 rounded-xl border border-border bg-surface p-5 sm:p-6"
	>
		<h2 id="acc-profile" class="text-base font-semibold text-text-primary">Profile</h2>
		<form
			method="POST"
			action="?/name"
			use:enhance={submit('name', 'Name saved')}
			class="flex flex-col gap-4"
		>
			<div class="grid gap-4 sm:grid-cols-2">
				<div class="flex flex-col gap-1.5">
					<Label for="acc-name">Name</Label>
					<Input id="acc-name" name="name" value={data.profile.name} required maxlength={80} />
				</div>
				<div class="flex flex-col gap-1.5">
					<Label for="acc-email">Email</Label>
					<Input id="acc-email" value={data.profile.email} disabled />
				</div>
			</div>
			{#if form?.form === 'name' && form.message}
				<p role="alert" class="text-sm text-danger-600">{form.message}</p>
			{/if}
			<div class="flex flex-wrap items-center justify-between gap-3">
				<p class="text-sm text-text-secondary">Changing your email isn't available yet.</p>
				<Button type="submit" variant="outline" disabled={busy === 'name'}>Save name</Button>
			</div>
		</form>
	</section>

	<section
		aria-labelledby="acc-password"
		class="flex flex-col gap-4 rounded-xl border border-border bg-surface p-5 sm:p-6"
	>
		<h2 id="acc-password" class="text-base font-semibold text-text-primary">Password</h2>
		<form
			method="POST"
			action="?/password"
			use:enhance={submit('password', 'Password changed', true)}
			class="flex flex-col gap-4"
		>
			<div class="grid gap-4 sm:grid-cols-2">
				<div class="flex flex-col gap-1.5">
					<Label for="acc-current">Current password</Label>
					<Input
						id="acc-current"
						name="currentPassword"
						type="password"
						autocomplete="current-password"
						required
					/>
				</div>
				<div class="flex flex-col gap-1.5">
					<Label for="acc-new">New password</Label>
					<Input
						id="acc-new"
						name="newPassword"
						type="password"
						autocomplete="new-password"
						minlength={MIN_PASSWORD_LENGTH}
						placeholder="{MIN_PASSWORD_LENGTH} characters or more"
						required
					/>
				</div>
			</div>
			{#if form?.form === 'password' && form.message}
				<p role="alert" class="text-sm text-danger-600">{form.message}</p>
			{/if}
			<div class="flex flex-wrap items-center justify-between gap-3">
				<label class="flex cursor-pointer items-center gap-2.5 text-sm text-text-secondary">
					<input
						type="checkbox"
						name="revokeOtherSessions"
						checked
						class="size-4 accent-primary-500"
					/>
					Sign out my other devices
				</label>
				<Button type="submit" disabled={busy === 'password'}>
					{busy === 'password' ? 'Changing…' : 'Change password'}
				</Button>
			</div>
		</form>
	</section>

	<AppearanceSettings />

	{#if data.bankSync.configured}
		<BankSyncSettings
			credentials={data.bankSync.credentials}
			callbackUrl={data.bankSync.callbackUrl}
		/>
	{/if}

	<section
		aria-labelledby="acc-sessions"
		class="flex flex-col gap-3 rounded-xl border border-border bg-surface p-5 sm:p-6"
	>
		<div class="flex flex-wrap items-center justify-between gap-3">
			<h2 id="acc-sessions" class="text-base font-semibold text-text-primary">Sessions</h2>
			{#if others > 0}
				<form
					method="POST"
					action="?/revokeOthers"
					use:enhance={submit('sessions', 'Signed out of your other devices')}
				>
					<Button type="submit" variant="outline" size="sm" disabled={busy === 'sessions'}>
						Sign out all other devices
					</Button>
				</form>
			{/if}
		</div>
		<ul class="flex flex-col">
			{#each data.sessions as s (s.id)}
				<li class="flex items-center gap-3 border-t border-border py-3.5">
					<span
						class="flex size-9 shrink-0 items-center justify-center rounded-lg bg-surface-sunken text-text-secondary"
						aria-hidden="true"
					>
						{#if s.mobile}<Smartphone size={18} />{:else}<Laptop size={18} />{/if}
					</span>
					<span class="grid min-w-0 flex-1 leading-snug">
						<span class="truncate text-sm font-semibold text-text-primary">{s.device}</span>
						<span class="truncate text-sm text-text-secondary">
							{s.current ? 'Active now' : `Last active ${formatRelativeTime(s.lastActive)}`}
						</span>
					</span>
					{#if s.current}
						<span
							class="rounded-full bg-success-50 px-2.5 py-0.5 text-xs font-semibold text-success-600"
						>
							This device
						</span>
					{:else}
						<form
							method="POST"
							action="?/revokeSession"
							use:enhance={submit('sessions', `Signed out of ${s.device}`)}
						>
							<input type="hidden" name="id" value={s.id} />
							<Button type="submit" variant="outline" size="sm" disabled={busy === 'sessions'}>
								Sign out
							</Button>
						</form>
					{/if}
				</li>
			{/each}
		</ul>
	</section>
</div>

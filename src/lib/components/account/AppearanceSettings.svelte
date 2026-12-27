<script lang="ts">
	import { setMode, userPrefersMode } from 'mode-watcher';
	import { Monitor, Moon, Sun } from '@lucide/svelte';
	import { cn } from '$lib/utils.js';

	const options = [
		{ value: 'light', label: 'Light', Icon: Sun },
		{ value: 'dark', label: 'Dark', Icon: Moon },
		{ value: 'system', label: 'System', Icon: Monitor }
	] as const;
</script>

<section class="rounded-xl border border-border bg-surface p-4 sm:p-5">
	<div class="flex flex-wrap items-center justify-between gap-4">
		<div>
			<h2 id="theme-label" class="text-sm font-semibold text-text-primary">Theme</h2>
			<p class="mt-0.5 text-xs text-text-secondary">
				Saved in this browser. System follows your device setting.
			</p>
		</div>
		<div
			role="group"
			aria-labelledby="theme-label"
			class="flex items-center gap-0.5 rounded-lg border border-border bg-surface-sunken p-0.5"
		>
			{#each options as opt (opt.value)}
				{@const active = userPrefersMode.current === opt.value}
				<button
					type="button"
					aria-pressed={active}
					onclick={() => setMode(opt.value)}
					class={cn(
						'flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors',
						active
							? 'bg-surface-selected text-text-primary shadow-sm'
							: 'text-text-tertiary hover:text-text-secondary'
					)}
				>
					<opt.Icon size={14} />
					{opt.label}
				</button>
			{/each}
		</div>
	</div>
</section>

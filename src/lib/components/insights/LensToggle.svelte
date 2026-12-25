<script lang="ts">
	import { cn } from '$lib/utils.js';

	type LensKey = 'me' | 'household';

	interface Props {
		value: LensKey;
		onchange: (l: LensKey) => void;
	}

	let { value, onchange }: Props = $props();

	const OPTIONS: { label: string; value: LensKey; title: string }[] = [
		{ label: 'Me', value: 'me', title: 'My share of each account and transaction' },
		{ label: 'Household', value: 'household', title: 'Every account I can see, in full' }
	];
</script>

<div
	class="flex items-center gap-0.5 rounded-lg border border-border bg-surface-sunken p-0.5"
	role="group"
	aria-label="Whose spending"
>
	{#each OPTIONS as opt (opt.value)}
		<button
			type="button"
			title={opt.title}
			aria-pressed={value === opt.value}
			onclick={() => onchange(opt.value)}
			class={cn(
				'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
				value === opt.value
					? 'bg-surface-selected text-text-primary shadow-sm'
					: 'text-text-tertiary hover:text-text-secondary'
			)}
		>
			{opt.label}
		</button>
	{/each}
</div>

<!--
	The app's single "AI" glyph: a 4-point spark. Lucide's multi-star `Sparkles` turns to mush
	below ~12px; a single spark stays crisp at 8–10px, which is where this lives (chip corners,
	inline captions). `variant="unsure"` is the hollow form — AI looked but didn't commit.
	`halo` draws a surface-coloured outline so the mark stays legible over a chip's border.
-->
<script lang="ts">
	import { cn } from '$lib/utils';

	interface Props {
		size?: number;
		variant?: 'suggested' | 'unsure';
		halo?: boolean;
		class?: string;
	}
	let { size = 10, variant = 'suggested', halo = false, class: className }: Props = $props();

	const SPARK = 'M5 0C5.35 2.9 7.1 4.65 10 5C7.1 5.35 5.35 7.1 5 10C4.65 7.1 2.9 5.35 0 5C2.9 4.65 4.65 2.9 5 0Z';
</script>

<svg
	width={size}
	height={size}
	viewBox="-1 -1 12 12"
	aria-hidden="true"
	class={cn(
		'shrink-0',
		variant === 'suggested' ? 'text-primary-500' : 'text-text-tertiary',
		className
	)}
>
	{#if halo}
		<path d={SPARK} fill="none" stroke="var(--color-surface)" stroke-width="2.5" stroke-linejoin="round" />
	{/if}
	<path
		d={SPARK}
		fill={variant === 'suggested' ? 'currentColor' : 'none'}
		stroke={variant === 'unsure' ? 'currentColor' : 'none'}
		stroke-width="1"
		stroke-linejoin="round"
	/>
</svg>

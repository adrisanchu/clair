<script lang="ts">
	import { AlertDialog as AlertDialogPrimitive } from 'bits-ui';
	import { cn } from '$lib/utils.js';

	let {
		ref = $bindable(null),
		class: className,
		...restProps
	}: AlertDialogPrimitive.ActionProps = $props();
</script>

<AlertDialogPrimitive.Action
	bind:ref
	class={cn(
		'inline-flex h-9 items-center justify-center rounded-lg bg-danger-solid px-4 text-sm font-medium text-white transition-colors hover:bg-danger-solid-hover focus-visible:ring-2 focus-visible:ring-danger-500 focus-visible:outline-none',
		className
	)}
	{...restProps}
/>

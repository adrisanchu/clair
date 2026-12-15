<script lang="ts">
	import { formatDay, movementDate } from '$lib/datetime';

	interface Props {
		leg: { accountingDate: Date; valueDate: Date | null };
	}
	let { leg }: Props = $props();

	// The day the money moved comes first, so both sides of a transfer show the same date even
	// when one bank booked it days later. The booking date is the one the Transactions page shows.
	const moved = $derived(formatDay(movementDate(leg)));
	const booked = $derived(formatDay(leg.accountingDate));
</script>

<!-- Breaks only between the two dates, never inside one. -->
<span class="whitespace-nowrap tabular-nums"
	>{moved}{#if booked !== moved}&nbsp;·{/if}</span
>{#if booked !== moved}{' '}<span
		class="whitespace-nowrap tabular-nums"
		title="The bank booked this on {booked}, but it took effect on {moved} (value date)"
		>booked {booked}</span
	>{/if}

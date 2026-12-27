<script lang="ts">
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import AppSidebar from '$lib/components/layout/AppSidebar.svelte';
	import * as Sidebar from '$lib/components/ui/sidebar';
	import { Toaster } from '$lib/components/ui/sonner';
	import AutoTagToast from '$lib/components/ai/AutoTagToast.svelte';
	import { autoTagRun } from '$lib/ai/auto-tag-run.svelte';
	import { dismissOffer, isOfferDismissed } from '$lib/ai/auto-tag-cta';
	import type { LayoutData } from './$types';

	interface Props {
		data: LayoutData;
		children: import('svelte').Snippet;
	}

	let { data, children }: Props = $props();

	// ── Auto-tag toast ───────────────────────────────────────────────────────────
	// One toast (id 'auto-tag') for both entry points: the passive offer below, and runs
	// started from the Transactions "Auto-tag" button. AutoTagToast changes in place with
	// `autoTagRun.status`; this effect only decides when it should exist.
	const TOAST_ID = 'auto-tag';
	// What the toast was last issued as — plain (non-reactive) bookkeeping for the effect.
	let toastMode: 'offer' | 'run' | null = null;

	// Remember "not now" at the CURRENT fresh count (read at call time, not at toast creation).
	const dismissCurrent = () => dismissOffer(data.untagged.fresh);

	function showToast(mode: 'offer' | 'run', offerCount: number) {
		toastMode = mode;
		toast.custom(AutoTagToast, {
			id: TOAST_ID,
			duration: Number.POSITIVE_INFINITY,
			// Swipe-dismiss only for the offer; a run's toast closes via its own buttons.
			dismissible: mode === 'offer',
			onDismiss: () => {
				if (autoTagRun.status === 'idle') dismissCurrent();
				toastMode = null;
			},
			componentProps: {
				offerCount,
				onnotnow: dismissCurrent,
				onclosed: () => (toastMode = null)
			}
		});
	}

	$effect(() => {
		const status = autoTagRun.status;
		if (status === 'running') {
			// Re-issue once when a run starts (from the offer or the Transactions button).
			if (toastMode !== 'run') showToast('run', data.untagged.fresh);
			return;
		}
		// done / error / cancelled: the toast is showing its outcome and closes itself.
		if (status !== 'idle') return;

		const fresh = data.untagged.fresh;
		const offer =
			data.aiAvailable &&
			fresh > 0 &&
			!page.url.pathname.startsWith('/upload') && // the upload flow tags on its own
			!isOfferDismissed(fresh);

		if (offer) showToast('offer', fresh); // same id → updates the count in place if open
		else if (toastMode === 'offer') {
			toast.dismiss(TOAST_ID);
			toastMode = null;
		}
	});
</script>

<Sidebar.Provider>
	<AppSidebar user={data.user} workspace={data.workspace} workspaces={data.workspaces} />

	<Sidebar.Inset class="bg-surface-raised">
		<!-- Top bar: sidebar toggle -->
		<header
			class="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-2 border-b border-border bg-surface px-4"
		>
			<Sidebar.Trigger class="-ml-1 text-text-secondary hover:text-text-primary" />
		</header>

		{@render children()}
	</Sidebar.Inset>
</Sidebar.Provider>

<Toaster position="bottom-right" mobileOffset={16} />

<script lang="ts">
	import './layout.css';
	import { ModeWatcher } from 'mode-watcher';
	import favicon from '$lib/assets/favicon.svg';
	import { DEFAULT_THEME_MODE, THEME_MODE_STORAGE_KEY } from '$lib/constants/theme';

	let { children } = $props();
</script>

<svelte:head><link rel="icon" href={favicon} /></svelte:head>
<ModeWatcher defaultMode={DEFAULT_THEME_MODE} modeStorageKey={THEME_MODE_STORAGE_KEY} />
{@render children()}

// ─── Colour mode (mode-watcher) ───────────────────────────────────────────────
// New browsers follow the OS. The Settings → Appearance selector calls mode-watcher's
// `setMode('light' | 'dark' | 'system')`, which saves the choice per browser under
// THEME_MODE_STORAGE_KEY. Browsers that used Clair while it was light-only have "light" saved,
// so they stay light until the user picks another mode.
export const DEFAULT_THEME_MODE = 'system' as const;

// Our own localStorage key rather than mode-watcher's default ("mode-watcher-mode"): that one
// may hold a stale value from before Clair set its own default.
export const THEME_MODE_STORAGE_KEY = 'clair-mode';

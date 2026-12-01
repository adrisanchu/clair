// ─── Colour mode (mode-watcher) ───────────────────────────────────────────────
// Clair is light-only for now: the components aren't dark-mode ready yet, and following the
// OS ("system") turned native checkboxes/scrollbars black for dark-OS users. A future Settings
// selector will call mode-watcher's `setMode('light' | 'dark' | 'system')`, which persists the
// choice under THEME_MODE_STORAGE_KEY.
export const DEFAULT_THEME_MODE = 'light' as const;

// Our own localStorage key rather than mode-watcher's default ("mode-watcher-mode"): browsers
// that already stored "system" under the default key would otherwise ignore DEFAULT_THEME_MODE.
// mode-watcher removes the old key when this one takes over.
export const THEME_MODE_STORAGE_KEY = 'clair-mode';

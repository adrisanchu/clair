// ─── Confidence thresholds ────────────────────────────────────────────────────
// Used by both server-side tagging logic and client-side UI.
// ≥ HIGH  → write category directly
// ≥ LOW   → write but flag as low-confidence
// < LOW   → skip (leave uncategorised)
export const CONFIDENCE_HIGH = 0.85;
export const CONFIDENCE_LOW = 0.6;

// ─── Model ───────────────────────────────────────────────────────────────────
export const AI_MODEL = 'claude-haiku-4-5-20251001';

// ─── Batching ────────────────────────────────────────────────────────────────
// TAG_BATCH_SIZE controls how many transactions per AI call.
// TAG_MAX_TOKENS covers the output for a full batch: with numeric IDs (not UUIDs)
// each item costs ~10 tokens, so 50 items ≈ 500 tokens — 2048 gives safe headroom.
// In-app re-tagging (POST /api/ai/tag) processes exactly ONE batch per request and the
// client loops with a keyset cursor — keeps each request well under serverless timeouts
// and gives the UI per-batch progress.
export const TAG_BATCH_SIZE = 50;
export const TAG_MAX_TOKENS = 2048;

// ─── Auto-tag CTA ────────────────────────────────────────────────────────────
// sessionStorage key holding the untagged ("fresh") count the user dismissed the CTA at;
// the CTA returns in a new session or once the count grows past it.
export const AUTO_TAG_DISMISS_KEY = 'clair:auto-tag-dismissed';
// How long the "N transactions tagged" toast stays before closing itself (paused on hover).
export const AUTO_TAG_RESULT_TOAST_MS = 8000;
// The progress bar shows one pill per batch up to this many batches, then a continuous bar.
export const AUTO_TAG_MAX_SEGMENTS = 12;

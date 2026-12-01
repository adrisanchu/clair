import { invalidate, invalidateAll } from '$app/navigation';

export type AutoTagStatus = 'idle' | 'running' | 'done' | 'error' | 'cancelled';
/** `unconfigured`: no API key · `unreachable`: the AI call failed · `request_failed`: our API/network. */
export type AutoTagError = 'unconfigured' | 'unreachable' | 'request_failed';

interface ChunkResponse {
	processed: number;
	tagged: number;
	skipped: number;
	nextCursor: string | null;
	aborted?: string;
}

/**
 * Client-side driver for in-app AI tagging. POSTs /api/ai/tag one chunk at a time, following
 * the keyset cursor until the server reports nothing left, so each request stays short and the
 * UI gets per-batch progress. A single module-level instance (`autoTagRun`) means a run keeps
 * going — and its progress stays visible — while the user navigates between (app) pages.
 */
class AutoTagRun {
	status = $state<AutoTagStatus>('idle');
	error = $state<AutoTagError | null>(null);
	/** Untagged rows when the run started — the denominator for progress. */
	total = $state(0);
	processed = $state(0);
	tagged = $state(0);
	skipped = $state(0);
	/** True between `cancel()` and the in-flight chunk finishing. */
	cancelling = $state(false);
	/** When the last run ended (done/cancelled/error) — lets UI show a result briefly, once. */
	finishedAt = $state<number | null>(null);

	progress = $derived(this.total > 0 ? Math.min(this.processed / this.total, 1) : 0);
	isRunning = $derived(this.status === 'running');

	#includeAttempted = false;

	/**
	 * Starts a run unless one is already in progress (double clicks are harmless).
	 * `includeAttempted: false` → only rows the AI has never answered for (passive CTA);
	 * `true` → also retry rows previously skipped as low-confidence (manual button).
	 */
	async start({ total, includeAttempted }: { total: number; includeAttempted: boolean }) {
		if (this.status === 'running') return;

		this.status = 'running';
		this.error = null;
		this.total = total;
		this.processed = 0;
		this.tagged = 0;
		this.skipped = 0;
		this.cancelling = false;
		this.#includeAttempted = includeAttempted;
		this.finishedAt = null;

		let cursor: string | null = null;
		try {
			do {
				if (this.cancelling) {
					this.status = 'cancelled';
					break;
				}

				const res = await fetch('/api/ai/tag', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ cursor, includeAttempted: this.#includeAttempted })
				});
				if (!res.ok) {
					this.#fail(res.status === 503 ? 'unconfigured' : 'request_failed');
					break;
				}

				const chunk: ChunkResponse = await res.json();
				if (chunk.aborted) {
					this.#fail('unreachable');
					break;
				}

				this.processed += chunk.processed;
				this.tagged += chunk.tagged;
				this.skipped += chunk.skipped;
				cursor = chunk.nextCursor;

				// Keep the untagged badges live between chunks (layout load only — cheap).
				await invalidate('app:untagged');
			} while (cursor);
		} catch {
			this.#fail('request_failed');
		}

		if (this.status === 'running') this.status = 'done';
		this.cancelling = false;
		this.finishedAt = Date.now();
		// Refresh the visible table/tab counts with the newly assigned categories.
		await invalidateAll();
	}

	/** Stops after the chunk currently in flight; rows already tagged stay tagged. */
	cancel() {
		if (this.status === 'running') this.cancelling = true;
	}

	/** Re-runs with the same scope after an error or a stop. */
	retry(total: number) {
		return this.start({ total, includeAttempted: this.#includeAttempted });
	}

	reset() {
		if (this.status === 'running') return;
		this.status = 'idle';
		this.error = null;
		this.processed = this.tagged = this.skipped = this.total = 0;
		this.finishedAt = null;
	}

	#fail(error: AutoTagError) {
		this.status = 'error';
		this.error = error;
	}
}

export const autoTagRun = new AutoTagRun();

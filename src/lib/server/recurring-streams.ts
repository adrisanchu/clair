/**
 * Recurring inflow streams (#91) — pure detection, no DB.
 *
 * A stream is one payer arriving in one account on a regular cadence with a stable amount: a
 * payslip, a pension, a partner's monthly contribution to a joint account. Detection looks at the
 * whole history of an account at once, which is what tells a payslip apart from a one-off
 * transfer: a single row can't, twelve monthly rows from the same payer can.
 *
 * The DB side (loading candidate rows, saving suggestions, applying decisions) lives in
 * `recurring-stream-detector.ts`.
 */
import { fold } from './transfer-matcher.js';
import { INCOME_DESCRIPTION_PATTERN } from '$lib/constants/income.js';
import {
	STREAM_AMOUNT_TOLERANCE,
	STREAM_CADENCES,
	STREAM_KEY_WORDS,
	STREAM_MIN_AMOUNT,
	STREAM_STABLE_SHARE,
	type StreamCadence,
	type StreamKind
} from '$lib/constants/recurring.js';

export interface StreamRow {
	id: string;
	bankAccountId: string;
	accountingDate: Date;
	/** Positive: only inflows make streams. */
	amount: number;
	currency: string;
	description: string;
	/** Debtor / creditor name when the bank exports one. */
	counterparty: string | null;
}

export interface DetectedStream {
	bankAccountId: string;
	matchKey: string;
	/** The latest payment's text, for display. */
	label: string;
	/** A hint for the user, never applied on its own. Null when nothing points either way. */
	suggestedKind: StreamKind | null;
	cadence: StreamCadence;
	occurrences: number;
	medianAmount: number;
	currency: string;
	/** Typical day of the month for a monthly stream (median), else null. */
	dayOfMonth: number | null;
	firstSeen: Date;
	lastSeen: Date;
	txIds: string[];
}

export interface StreamContext {
	/** Names of the workspace's members. A payer named like one is a contribution, not income. */
	memberNames: string[];
}

const DAY_MS = 86_400_000;

/**
 * The key that ties a row to its stream: the payer's name when the bank gives one, else the
 * description, folded, without numbers or references (which change every month), first words only.
 */
export function streamKey(row: Pick<StreamRow, 'description' | 'counterparty'>): string {
	const source = row.counterparty?.trim() || row.description;
	const words = fold(source).match(/[a-z]{2,}/g) ?? [];
	return words.slice(0, STREAM_KEY_WORDS).join(' ');
}

function median(values: number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function dayGap(a: Date, b: Date): number {
	return Math.round(Math.abs(b.getTime() - a.getTime()) / DAY_MS);
}

/** The cadence whose gap range holds the median gap, when there are enough payments for it. */
function detectCadence(dates: Date[]): StreamCadence | null {
	if (dates.length < 2) return null;
	const gaps = dates.slice(1).map((d, i) => dayGap(dates[i], d));
	const typical = median(gaps);
	for (const [name, c] of Object.entries(STREAM_CADENCES) as [
		StreamCadence,
		(typeof STREAM_CADENCES)[StreamCadence]
	][]) {
		if (typical >= c.minGap && typical <= c.maxGap && dates.length >= c.minCount) return name;
	}
	return null;
}

/** True when most amounts sit within the tolerance of the median (pay rises and bonuses allowed). */
function isStable(amounts: number[], med: number): boolean {
	const close = amounts.filter((a) => Math.abs(a - med) <= med * STREAM_AMOUNT_TOLERANCE).length;
	return close / amounts.length >= STREAM_STABLE_SHARE;
}

/** A member's name matches when every word of it (3+ letters) appears in the stream's key. */
function namesMember(key: string, memberNames: string[]): boolean {
	const keyWords = new Set(key.split(' '));
	return memberNames.some((name) => {
		const words = fold(name).match(/[a-z]{3,}/g) ?? [];
		return words.length > 0 && words.every((w) => keyWords.has(w));
	});
}

function suggestKind(key: string, rows: StreamRow[], ctx: StreamContext): StreamKind | null {
	if (rows.some((r) => INCOME_DESCRIPTION_PATTERN.test(r.description))) return 'income';
	if (namesMember(key, ctx.memberNames)) return 'transfer';
	return null;
}

/**
 * The stream's current level: the longest run of the latest payments that has a cadence and a
 * stable amount on its own. A contribution that drops from 1,000 to 500 a month is still one
 * stream, described by its recent payments; the older ones still share its key.
 */
function currentRun(
	sorted: StreamRow[]
): { run: StreamRow[]; cadence: StreamCadence; med: number } | null {
	for (let start = 0; start <= sorted.length - 2; start++) {
		const run = sorted.slice(start);
		const cadence = detectCadence(run.map((r) => r.accountingDate));
		if (!cadence) continue;
		const med = median(run.map((r) => r.amount));
		if (
			!isStable(
				run.map((r) => r.amount),
				med
			)
		)
			continue;
		// The run starts at its first payment at the current level, not at an older outlier.
		const near = (r: StreamRow) => Math.abs(r.amount - med) <= med * STREAM_AMOUNT_TOLERANCE;
		const trimmed = run.slice(Math.max(0, run.findIndex(near)));
		const trimmedCadence = detectCadence(trimmed.map((r) => r.accountingDate));
		return trimmedCadence
			? { run: trimmed, cadence: trimmedCadence, med: median(trimmed.map((r) => r.amount)) }
			: { run, cadence, med };
	}
	return null;
}

/**
 * Finds the recurring inflow streams in a set of rows (any accounts; streams never cross
 * accounts). Rows that aren't positive, or are below STREAM_MIN_AMOUNT, are ignored.
 */
export function detectRecurringStreams(rows: StreamRow[], ctx: StreamContext): DetectedStream[] {
	const groups = new Map<string, StreamRow[]>();
	for (const row of rows) {
		if (!(row.amount >= STREAM_MIN_AMOUNT)) continue;
		const key = streamKey(row);
		if (!key) continue;
		const groupKey = `${row.bankAccountId}\u0000${row.currency}\u0000${key}`;
		const list = groups.get(groupKey) ?? [];
		list.push(row);
		groups.set(groupKey, list);
	}

	const streams: DetectedStream[] = [];
	for (const [groupKey, list] of groups) {
		const sorted = [...list].sort(
			(a, b) => a.accountingDate.getTime() - b.accountingDate.getTime()
		);
		const current = currentRun(sorted);
		if (!current) continue;
		const { run, cadence, med } = current;

		const key = groupKey.split('\u0000')[2];
		const last = run[run.length - 1];
		streams.push({
			bankAccountId: last.bankAccountId,
			matchKey: key,
			label: last.counterparty?.trim() || last.description,
			suggestedKind: suggestKind(key, sorted, ctx),
			cadence,
			occurrences: run.length,
			medianAmount: med,
			currency: last.currency,
			dayOfMonth:
				cadence === 'monthly'
					? Math.round(median(run.map((r) => r.accountingDate.getDate())))
					: null,
			firstSeen: run[0].accountingDate,
			lastSeen: last.accountingDate,
			txIds: run.map((r) => r.id)
		});
	}
	return streams.sort((a, b) => b.medianAmount - a.medianAmount);
}

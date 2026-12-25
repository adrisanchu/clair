/**
 * Ranks link candidates for the picker — pure, no DB. `queryLinkCandidates` loads the rows within
 * the search window; this orders them by how likely they are to be the other side, so the right
 * row is first from either direction (an expense looks for paybacks, a payback for expenses).
 */
import { significantWords } from './transfer-matcher.js';
import { streamKey } from './recurring-streams.js';
import { LINK_SCORE, LINK_TOLERANCE_ROUNDING } from '$lib/constants/links.js';

export interface RankLeg {
	id: string;
	description: string;
	/** Signed bank amount. */
	amount: number;
	/** EUR still open: of an expense, what hasn't come back; of a payback, what isn't used. */
	openEur: number;
	daysDiff: number;
}

/** "description key → description key" of a link, payback first, to spot repeated pairs. */
export function pairKey(paybackDescription: string, expenseDescription: string): string {
	return `${streamKey({ description: paybackDescription, counterparty: null })}\u001f${streamKey({ description: expenseDescription, counterparty: null })}`;
}

/** True when `part` is 1/n of `whole` for some n in 2…12, within the tolerance. */
function isEvenSplit(whole: number, part: number, toleranceEur: number): boolean {
	if (part <= 0) return false;
	const n = Math.round(whole / part);
	return n >= 2 && n <= 12 && Math.abs(whole - n * part) <= toleranceEur + LINK_TOLERANCE_ROUNDING;
}

export function scoreLinkCandidate(
	source: RankLeg,
	candidate: RankLeg,
	ctx: { toleranceEur: number; pastPairs: Set<string> }
): number | null {
	if (candidate.openEur <= LINK_TOLERANCE_ROUNDING) return null; // already settled
	const payback = source.amount > 0 ? source : candidate;
	const expense = source.amount > 0 ? candidate : source;

	let score = LINK_SCORE.perDay * candidate.daysDiff;
	const excess = payback.openEur - expense.openEur;
	if (Math.abs(excess) <= ctx.toleranceEur + LINK_TOLERANCE_ROUNDING)
		score += LINK_SCORE.exactAmount;
	else if (excess < 0) {
		score += LINK_SCORE.partAmount * (payback.openEur / expense.openEur);
		if (isEvenSplit(Math.abs(expense.amount), Math.abs(payback.amount), ctx.toleranceEur))
			score += LINK_SCORE.evenSplit;
	}

	const a = significantWords(source.description);
	for (const w of significantWords(candidate.description)) {
		if (a.has(w)) {
			score += LINK_SCORE.sharedWord;
			break;
		}
	}
	if (ctx.pastPairs.has(pairKey(payback.description, expense.description)))
		score += LINK_SCORE.pastLink;
	return score;
}

/** Candidates best first; settled ones dropped. Equal scores keep the closest in time first. */
export function rankLinkCandidates<T extends RankLeg>(
	source: RankLeg,
	candidates: T[],
	ctx: { toleranceEur: number; pastPairs: Set<string> }
): (T & { score: number })[] {
	return candidates
		.map((c) => ({ ...c, score: scoreLinkCandidate(source, c, ctx) }))
		.filter((c): c is T & { score: number } => c.score !== null)
		.sort((x, y) => y.score - x.score || x.daysDiff - y.daysDiff);
}

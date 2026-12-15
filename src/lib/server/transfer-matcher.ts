import {
	ATM_WITHDRAWAL_PATTERN,
	PERSON_TO_PERSON_PATTERN,
	TRANSFER_AUTO_MARGIN,
	TRANSFER_AUTO_MIN_SCORE,
	TRANSFER_AUTO_WINDOW_DAYS,
	TRANSFER_MAX_SUGGESTIONS,
	TRANSFER_SCORE
} from '$lib/constants/transfers.js';

/**
 * Decides which transactions are the two sides of one transfer. Pure: no DB access, so the import,
 * the tests and scripts/backtest-transfers.ts all run the same rules.
 */

/** One transaction, with what the matcher needs to know about its account. */
export interface MatchLeg {
	id: string;
	bankAccountId: string;
	accountName: string;
	institutionName: string;
	accountType: 'bank' | 'cash';
	/** Last 4 IBAN digits of this leg's own account. */
	ibanLast4: string | null;
	accountingDate: Date;
	amount: number;
	currency: string;
	description: string;
	notes: string | null;
	/** Last 4 IBAN digits of the other party, when the bank exports them. */
	counterpartyIbanLast4: string | null;
	isTransfer: boolean;
}

/** A settled pair, as evidence of where a given description usually goes. */
export interface PastLink {
	outAccountId: string;
	outDescription: string;
	inAccountId: string;
	inDescription: string;
}

export type MatchReason =
	| 'iban'
	| 'same_name'
	| 'names_account'
	| 'cash_withdrawal'
	| 'past_links'
	| 'both_flagged';

export interface ScoredPair {
	outId: string;
	inId: string;
	score: number;
	reasons: MatchReason[];
	daysDiff: number;
}

export interface MatchResult {
	/** Pairs certain enough to link without asking, in the order they were decided. */
	links: ScoredPair[];
	/** Open alternatives per new transaction, best first. */
	suggestions: Map<string, ScoredPair[]>;
}

const DAY_MS = 86_400_000;

/** Words that say "this is a transfer" or name a kind of account, not a person or a bank. */
const GENERIC_WORDS = new Set([
	...['trans', 'transf', 'transfer', 'transferencia', 'transferir', 'traspaso', 'inmediata'],
	...['incoming', 'outgoing', 'instant', 'payment', 'pago', 'abono', 'recarga', 'favor', 'propio'],
	...['desde', 'para', 'from', 'invertir', 'orden', 'concepto'],
	...['bank', 'banco', 'cash', 'account', 'cuenta']
]);

/** Lower-cased words of 4+ letters without accents, minus the generic ones. */
function significantWords(text: string): Set<string> {
	const words = fold(text).match(/[a-z]{4,}/g) ?? [];
	return new Set(words.filter((w) => !GENERIC_WORDS.has(w)));
}

function fold(text: string): string {
	return text
		.normalize('NFD')
		.replace(/\p{Diacritic}/gu, '')
		.toLowerCase();
}

function utcDay(d: Date): number {
	return Math.floor(d.getTime() / DAY_MS);
}

/** Whole calendar days between two bookings. Dates are stored as wall clock in UTC. */
function calendarDays(a: Date, b: Date): number {
	return Math.abs(utcDay(a) - utcDay(b));
}

/**
 * Days apart as evidence. Some banks book a weekend payment on the following Monday, so a
 * Saturday or Sunday against that Monday counts as the same day.
 */
function bookingGap(a: Date, b: Date): number {
	const [first, last] = a <= b ? [a, b] : [b, a];
	const days = calendarDays(first, last);
	const weekend = first.getUTCDay() === 6 || first.getUTCDay() === 0;
	return weekend && last.getUTCDay() === 1 && days <= 2 ? 0 : days;
}

/** Per-leg text, folded and split once instead of once per pair. */
interface LegText {
	folded: string;
	words: Set<string>;
	accountWords: string[];
	/** Letters after an unclosed "(" at the very end: a name the bank cut short, e.g. "(C". */
	cutOff: string | null;
}

function readText(leg: MatchLeg): LegText {
	const text = `${leg.description} ${leg.notes ?? ''}`;
	return {
		folded: fold(text),
		words: significantWords(text),
		accountWords: [...significantWords(`${leg.accountName} ${leg.institutionName}`)],
		cutOff: fold(leg.description.trim()).match(/\(([a-z]+)$/)?.[1] ?? null
	};
}

function namesAccount(text: LegText, other: LegText): boolean {
	return other.accountWords.some(
		(w) =>
			new RegExp(`\\b${w}`).test(text.folded) || (text.cutOff !== null && w.startsWith(text.cutOff))
	);
}

/** How often each exact description on an account has been linked to each other account. */
class LinkHistory {
	private counts = new Map<string, Map<string, number>>();

	private static key(accountId: string, description: string): string {
		return `${accountId}\n${description}`;
	}

	private count(accountId: string, description: string, otherAccountId: string): void {
		const key = LinkHistory.key(accountId, description);
		const byAccount = this.counts.get(key) ?? new Map<string, number>();
		byAccount.set(otherAccountId, (byAccount.get(otherAccountId) ?? 0) + 1);
		this.counts.set(key, byAccount);
	}

	add(link: PastLink): void {
		this.count(link.outAccountId, link.outDescription, link.inAccountId);
		this.count(link.inAccountId, link.inDescription, link.outAccountId);
	}

	/** Share (0–1) of this description's links that go to `otherAccountId`; null when it has none. */
	share(leg: MatchLeg, otherAccountId: string): number | null {
		const byAccount = this.counts.get(LinkHistory.key(leg.bankAccountId, leg.description));
		if (!byAccount) return null;
		let total = 0;
		for (const n of byAccount.values()) total += n;
		return (byAccount.get(otherAccountId) ?? 0) / total;
	}
}

function scorePair(
	out: MatchLeg,
	inn: MatchLeg,
	texts: Map<string, LegText>,
	history: LinkHistory
): ScoredPair {
	const outText = texts.get(out.id)!;
	const inText = texts.get(inn.id)!;
	const reasons: MatchReason[] = [];
	let score = TRANSFER_SCORE.perDay * bookingGap(out.accountingDate, inn.accountingDate);

	// Positive evidence only: a mismatch can just mean the account was saved with other digits.
	const ibanMatches = (a: MatchLeg, b: MatchLeg) =>
		!!a.counterpartyIbanLast4 && a.counterpartyIbanLast4 === b.ibanLast4;
	if (ibanMatches(out, inn) || ibanMatches(inn, out)) {
		score += TRANSFER_SCORE.iban;
		reasons.push('iban');
	}
	// Two shared words, so a common first name alone is not enough.
	if ([...outText.words].filter((w) => inText.words.has(w)).length >= 2) {
		score += TRANSFER_SCORE.sameName;
		reasons.push('same_name');
	}
	if (namesAccount(outText, inText) || namesAccount(inText, outText)) {
		score += TRANSFER_SCORE.namesAccount;
		reasons.push('names_account');
	}
	const [cashLeg, bankLeg] = inn.accountType === 'cash' ? [inn, out] : [out, inn];
	if (cashLeg.accountType === 'cash' && ATM_WITHDRAWAL_PATTERN.test(bankLeg.description)) {
		score += TRANSFER_SCORE.cashWithdrawal;
		reasons.push('cash_withdrawal');
	}

	let seenTogether = false;
	for (const [leg, other] of [
		[out, inn],
		[inn, out]
	]) {
		const share = history.share(leg, other.bankAccountId);
		if (share === null) continue;
		if (share === 0) score += TRANSFER_SCORE.pastLinksElsewhere;
		else {
			score += TRANSFER_SCORE.pastLinks * share;
			seenTogether = true;
		}
	}
	if (seenTogether) reasons.push('past_links');

	if (out.isTransfer && inn.isTransfer) {
		score += TRANSFER_SCORE.bothFlagged;
		reasons.push('both_flagged');
	}

	return {
		outId: out.id,
		inId: inn.id,
		score,
		reasons,
		daysDiff: calendarDays(out.accountingDate, inn.accountingDate)
	};
}

/**
 * Pairs up transfers among `legs`. Callers pass only legs that are free to link: posted, not yet
 * linked, not a conversion leg and not an opening balance.
 *
 * Two legs can pair when they sit in different accounts, mirror each other's amount in the same
 * currency, are at most TRANSFER_AUTO_WINDOW_DAYS apart, and at least ONE of them is flagged as a
 * transfer. Which one doesn't matter: a bank often labels only its own side ("A INVERTIR" against
 * "TRANS INM/ …"). At least one must be in `newIds`, so old history is never relinked by surprise.
 *
 * The best-scoring pair is linked first, as long as no competing pair (one sharing a leg with it)
 * comes within TRANSFER_AUTO_MARGIN. Rows with the same account and description are
 * interchangeable, so they don't compete with each other: identical twins pair off by date. Every
 * link also counts as history for the next one. The outcome doesn't depend on the order of `legs`.
 */
export function matchTransfers(
	legs: MatchLeg[],
	newIds: ReadonlySet<string>,
	pastLinks: PastLink[] = []
): MatchResult {
	const history = new LinkHistory();
	for (const link of pastLinks) history.add(link);

	const usable = legs.filter(
		(l) => l.amount !== 0 && !PERSON_TO_PERSON_PATTERN.test(`${l.description} ${l.notes ?? ''}`)
	);
	const byId = new Map(usable.map((l) => [l.id, l]));
	const texts = new Map(usable.map((l) => [l.id, readText(l)]));

	const byAmount = new Map<string, { out: MatchLeg[]; inn: MatchLeg[] }>();
	for (const leg of usable) {
		const key = `${leg.currency} ${Math.abs(leg.amount).toFixed(4)}`;
		const group = byAmount.get(key) ?? { out: [], inn: [] };
		(leg.amount < 0 ? group.out : group.inn).push(leg);
		byAmount.set(key, group);
	}

	let open: [MatchLeg, MatchLeg][] = [];
	for (const group of byAmount.values()) {
		for (const out of group.out) {
			for (const inn of group.inn) {
				if (out.bankAccountId === inn.bankAccountId) continue;
				if (!out.isTransfer && !inn.isTransfer) continue;
				if (calendarDays(out.accountingDate, inn.accountingDate) > TRANSFER_AUTO_WINDOW_DAYS)
					continue;
				open.push([out, inn]);
			}
		}
	}

	const interchangeable = (a: string, b: string) => {
		const x = byId.get(a)!;
		const y = byId.get(b)!;
		return x.bankAccountId === y.bankAccountId && x.description === y.description;
	};
	const isNew = (p: ScoredPair) => newIds.has(p.outId) || newIds.has(p.inId);
	const rank = () =>
		open
			.map(([out, inn]) => scorePair(out, inn, texts, history))
			.sort(
				(a, b) =>
					b.score - a.score ||
					a.daysDiff - b.daysDiff ||
					utcDay(byId.get(a.outId)!.accountingDate) - utcDay(byId.get(b.outId)!.accountingDate) ||
					utcDay(byId.get(a.inId)!.accountingDate) - utcDay(byId.get(b.inId)!.accountingDate) ||
					a.outId.localeCompare(b.outId) ||
					a.inId.localeCompare(b.inId)
			);

	const isClearWinner = (pair: ScoredPair, all: ScoredPair[]) =>
		all.every((rival) => {
			const sharesOut = rival.outId === pair.outId;
			const sharesIn = rival.inId === pair.inId;
			if (sharesOut === sharesIn) return true; // the pair itself, or unrelated to it
			const twins = sharesOut
				? interchangeable(rival.inId, pair.inId)
				: interchangeable(rival.outId, pair.outId);
			const margin = twins ? 0 : TRANSFER_AUTO_MARGIN;
			return pair.score - rival.score >= margin;
		});

	const links: ScoredPair[] = [];
	let ranked = rank();
	for (;;) {
		const next = ranked.find(
			(p) => p.score >= TRANSFER_AUTO_MIN_SCORE && isNew(p) && isClearWinner(p, ranked)
		);
		if (!next) break;
		links.push(next);
		const out = byId.get(next.outId)!;
		const inn = byId.get(next.inId)!;
		history.add({
			outAccountId: out.bankAccountId,
			outDescription: out.description,
			inAccountId: inn.bankAccountId,
			inDescription: inn.description
		});
		open = open.filter(([o, i]) => o.id !== next.outId && i.id !== next.inId);
		ranked = rank();
	}

	// What's left is for the user to decide, listed under the new transaction (the outgoing one
	// when both are new, so each pair shows once).
	const suggestions = new Map<string, ScoredPair[]>();
	for (const pair of ranked) {
		if (!isNew(pair)) continue;
		const sourceId = newIds.has(pair.outId) ? pair.outId : pair.inId;
		const list = suggestions.get(sourceId) ?? [];
		if (list.length < TRANSFER_MAX_SUGGESTIONS) list.push(pair);
		suggestions.set(sourceId, list);
	}

	return { links, suggestions };
}

/**
 * Scores how likely each candidate is to be `source`'s counterpart, for ordering the manual
 * pairing dialog. No eligibility rules apply: the caller has already chosen the candidates.
 */
export function scoreCandidates(
	source: MatchLeg,
	candidates: MatchLeg[],
	pastLinks: PastLink[]
): Map<string, number> {
	const history = new LinkHistory();
	for (const link of pastLinks) history.add(link);
	const texts = new Map([source, ...candidates].map((l) => [l.id, readText(l)]));
	return new Map(
		candidates.map((c) => [
			c.id,
			(source.amount < 0
				? scorePair(source, c, texts, history)
				: scorePair(c, source, texts, history)
			).score
		])
	);
}

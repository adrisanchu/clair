/**
 * Days before/after a transaction to consider when matching transfer / conversion
 * counterparts, both in the auto-candidate dropdown (`queryTransferCandidates`) and
 * the manual browse (`queryPairableTransactions`).
 *
 * Kept as a constant so it can later be made user-configurable from Settings.
 */
export const TRANSFER_MATCH_WINDOW_DAYS = 7;

/**
 * Days before/after a flagged foreign FX anchor to search for its EUR funding/receiving
 * leg during automatic conversion detection (`resolveForeignAnchor`).
 */
export const FX_ANCHOR_WINDOW_DAYS = 3;

/**
 * Rate-plausibility guard for automatic conversion detection. When earlier conversions
 * already exist for the same foreign currency, a new auto-match is only accepted if its
 * implied rate is within this fraction of the median known rate. Stops the anchor matcher
 * from binding a foreign exchange to an unrelated EUR row (a purchase, an ATM withdrawal),
 * which produces a wildly off rate. The first conversion in a currency has no baseline and
 * is accepted on the strength of the flagged-EUR-leg requirement alone.
 */
export const FX_RATE_TOLERANCE = 0.25;

/**
 * Description wording that identifies a currency-exchange leg, as a Postgres POSIX
 * regex (used with `~*` in the conversion detectors). This is the query-time twin of
 * each parser's `fxCandidateDescriptionPattern` — it lets detection recognise a
 * conversion from its description even when `isFxCandidate` was never set at parse
 * time (rows imported before the flag existed, or from a profile without a type
 * column). Keep in sync with the profile regexes (which additionally use JS `\b`
 * boundaries that POSIX `~*` does not need here).
 */
export const FX_DESCRIPTION_SQL_PATTERN = 'conversi[oó]n a|exchanged to|cambio de divisas?';

/**
 * Description wording that identifies a cash withdrawal from a bank account (ATM /
 * over-the-counter). These rows are flagged as transfer candidates at import time so
 * they surface for pairing with a matching deposit in a manual cash account (issue #68).
 * Applied on top of each profile's `transferTypes`, so it works even for banks that
 * export no type column (e.g. Bankinter). Case- and accent-insensitive at the call site.
 */
export const ATM_WITHDRAWAL_PATTERN =
	/extracto en cajero|retirada de efectivo|disposici[oó]n de efectivo|reintegro cajero|cash withdrawal|atm withdrawal/i;

/**
 * Days before/after a transaction in which the import may link (or suggest) its counterpart on
 * its own. Deliberately tighter than TRANSFER_MATCH_WINDOW_DAYS, which bounds the manual search.
 */
export const TRANSFER_AUTO_WINDOW_DAYS = 3;

/**
 * Evidence weights for pairing two legs (see `scorePair` in server/transfer-matcher.ts). Amount,
 * currency and date window are preconditions, not evidence: these only decide between legs that
 * already mirror each other.
 */
export const TRANSFER_SCORE = {
	/** The IBAN digits the bank gives for the other party are the other leg's account. */
	iban: 5,
	/** Both legs are flagged as transfers (by the bank's type column, the wording or the AI). */
	bothFlagged: 0.5,
	/** The same person's name appears on both legs. */
	sameName: 2,
	/** One leg's text names the other leg's bank or account. */
	namesAccount: 2,
	/** An ATM withdrawal and a deposit in a cash account. */
	cashWithdrawal: 2,
	/** Scaled by the share of past links that join this exact description to that account. */
	pastLinks: 2,
	/** This exact description has past links, and none of them go to that account. */
	pastLinksElsewhere: -1,
	/** Per day between the two movements (value date when it's earlier than the booking). */
	perDay: -0.5
} as const;

/** Lowest score that links a pair without asking. One flagged leg and nothing else scores 0. */
export const TRANSFER_AUTO_MIN_SCORE = 0.5;

/** How far ahead of every competing pair a link must be; closer than this, the user decides. */
export const TRANSFER_AUTO_MARGIN = 1;

/** Most candidates listed for one transaction when the user has to choose. */
export const TRANSFER_MAX_SUGGESTIONS = 5;

/**
 * Payments between people (Bizum). They move money to someone else, so they are never a transfer
 * between the user's own accounts: the matcher skips them and the AI can't flag them as one.
 */
export const PERSON_TO_PERSON_PATTERN = /\bbizum\b/i;

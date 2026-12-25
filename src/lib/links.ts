/**
 * Transaction links — pure netting rules, shared by server and client. The SQL twin used by every
 * report is `linkNettingSql` in server/db/queries.ts; keep them in step.
 *
 * A link gives part (or all) of an inflow `from` to an outflow `to`. Amounts are in `from`'s
 * currency; across currencies the allocation is valued with `from`'s own EUR rate.
 *  - the outflow counts at  eur + Σ allocations it received   (−60 + 20 + 20 = −20)
 *  - the inflow counts at   eur − Σ allocations it gave        (+20 − 20 = 0)
 */

export interface LinkLeg {
	/** Signed amount in the row's own currency. */
	amount: number;
	/** Signed EUR value of the row (amount itself when EUR). */
	eur: number;
}

/** EUR value of a link's allocation: `amount` of `from` (null = all of it) at `from`'s EUR rate. */
export function allocationEur(from: LinkLeg, amount: number | null): number {
	if (from.amount === 0) return 0;
	return (amount ?? from.amount) * (from.eur / from.amount);
}

/** EUR a row counts for in reports once its links are netted. */
export function netEur(
	row: LinkLeg,
	received: { from: LinkLeg; amount: number | null }[],
	given: { amount: number | null }[]
): number {
	const inEur = received.reduce((t, l) => t + allocationEur(l.from, l.amount), 0);
	const outEur = given.reduce((t, l) => t + allocationEur(row, l.amount), 0);
	return row.eur + inEur - outEur;
}

/** Rounding slack when comparing allocations (4-decimal storage, FX rates). */
export const LINK_TOLERANCE = 0.005;

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

export type LinkPlan =
	| { error: string }
	| {
			/** What to store: the part of `from` given to `to` (its currency), null = all of it. */
			amount: number | null;
			/** EUR left on the payback because the link was capped at what the expense still cost. */
			leftoverEur: number;
	  };

/**
 * Decides what a new link stores, given what both rows already have. `from` must be an inflow and
 * `to` an outflow; `from` can't give more than it has left. When the allocation is larger than
 * what's left of the expense by no more than `toleranceEur` (a friend rounding 66.99 up to 67), the
 * link is capped at the expense's remaining cost and the difference stays on the payback; beyond
 * that it's refused, so the expense's net never turns positive.
 */
export function planLink(args: {
	from: LinkLeg;
	to: LinkLeg;
	amount: number | null;
	/** Existing allocations out of `from` (its currency; null = all of it). */
	fromGiven: (number | null)[];
	/** Existing allocations into `to`, already in EUR. */
	toReceivedEur: number;
	/** The workspace's payback tolerance, in EUR. */
	toleranceEur: number;
}): LinkPlan {
	const { from, to, amount, fromGiven, toReceivedEur, toleranceEur } = args;
	if (!(from.amount > 0)) return { error: 'The paying-back transaction must be money coming in' };
	if (!(to.amount < 0)) return { error: 'The linked transaction must be money going out' };
	if (amount !== null && !(amount > 0)) return { error: 'The amount must be above zero' };
	if (fromGiven.some((g) => g === null)) return { error: 'This payment is already fully linked' };

	const given = fromGiven.reduce<number>((t, g) => t + (g ?? 0), 0);
	const fromLeft = from.amount - given;
	if (fromLeft <= LINK_TOLERANCE) return { error: 'This payment has no amount left to link' };
	if (amount !== null && amount > fromLeft + LINK_TOLERANCE)
		return { error: 'The amount is larger than what is left of this payment' };

	const rate = from.eur / from.amount;
	const toLeftEur = -to.eur - toReceivedEur;
	if (toLeftEur <= LINK_TOLERANCE) return { error: 'This expense is already fully paid back' };

	const wanted = amount ?? fromLeft;
	const excessEur = wanted * rate - toLeftEur;
	if (excessEur <= LINK_TOLERANCE) {
		// Store an explicit amount once part of the payment is used elsewhere: null means "all of it".
		const store = amount === null && given === 0 ? null : round4(wanted);
		return { amount: store, leftoverEur: 0 };
	}
	if (excessEur <= toleranceEur + LINK_TOLERANCE)
		return { amount: round4(toLeftEur / rate), leftoverEur: round4(excessEur) };
	return {
		error: `That pays back ${excessEur.toFixed(2)} € more than the expense has left. Type the part that is for this expense.`
	};
}

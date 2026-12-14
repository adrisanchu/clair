/**
 * Category-related constants shared by the insights breakdown (server queries +
 * client transforms). Importable from both `$lib/server` and Svelte components.
 * Dependency-free on purpose: `db/schema.ts` imports it by relative path (drizzle-kit
 * can't resolve `$lib`).
 */

/**
 * How a category's transactions count in reports:
 *  - `expense`: spending (the default)
 *  - `income`: salary, interest, dividends… — never spending
 *  - `investment`: money moved into / out of an asset (fund/stock buys and sells) — neither
 *    spending nor income
 * Transfers are NOT a kind: they relate two rows and live in `transactions.isTransfer`.
 */
export const CATEGORY_KINDS = ['expense', 'income', 'investment'] as const;
export type CategoryKind = (typeof CATEGORY_KINDS)[number];

export const DEFAULT_CATEGORY_KIND: CategoryKind = 'expense';

export const CATEGORY_KIND_LABELS: Record<CategoryKind, string> = {
	expense: 'Expense',
	income: 'Income',
	investment: 'Investment'
};

export function isCategoryKind(value: unknown): value is CategoryKind {
	return typeof value === 'string' && (CATEGORY_KINDS as readonly string[]).includes(value);
}

/**
 * Effective kind of a category: its own kind, else its parent's (a subcategory's `null`
 * means "same as parent"), else `expense`. Pass `null` for a label with no category row
 * (e.g. an unmapped bank category) — it counts as spending, as before kinds existed.
 */
export function effectiveKind(
	category: { kind: CategoryKind | null } | null | undefined,
	parent?: { kind: CategoryKind | null } | null
): CategoryKind {
	return category?.kind ?? parent?.kind ?? DEFAULT_CATEGORY_KIND;
}

/**
 * Stored kind for a category being re-nested, chosen so the move never changes how its
 * rows count (its effective kind is preserved):
 *  - becoming top-level (`newParent === null`) → the effective kind, stored explicitly
 *    (top-level categories always carry one);
 *  - moving under a parent → `null` ("same as parent") when that already matches, else the
 *    effective kind kept as an explicit override.
 */
export function kindAfterMove(
	own: CategoryKind | null,
	oldParent: { kind: CategoryKind | null } | null | undefined,
	newParent: { kind: CategoryKind | null } | null
): CategoryKind | null {
	const current = effectiveKind({ kind: own }, oldParent);
	if (newParent === null) return current;
	return current === effectiveKind(newParent) ? null : current;
}

/**
 * Name of the canonical income category. The insights breakdown counts net spend
 * per category and excludes this one — income is not "spending" and would otherwise
 * dominate the donut with a large positive (inflow) slice.
 */
export const INCOME_CATEGORY = 'Income';

/** Bucket label for transactions whose effective category is null / unknown. */
export const UNCATEGORIZED_LABEL = 'Uncategorized';

/** How many of the top categories (by spend) the timeline pre-selects. */
export const TIMELINE_DEFAULT_SERIES = 5;

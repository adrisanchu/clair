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

/** Section headers when a list of categories is grouped by kind. */
export const CATEGORY_KIND_GROUP_LABELS: Record<CategoryKind, string> = {
	expense: 'Spending',
	income: 'Income',
	investment: 'Investments'
};

/** One line under each group header in Settings › Categories. */
export const CATEGORY_KIND_GROUP_DESCRIPTIONS: Record<CategoryKind, string> = {
	expense: 'Counts in your spending.',
	income: 'Money you earn: salary, interest, benefits.',
	investment: 'Money moved into assets: purchases minus sales. Returns can count as income.'
};

/**
 * Why an income subcategory under an investment category is not a mistake: that pairing is
 * what the Investments card reads as returns (see `buildInvestmentSeries`).
 */
export const INVESTMENT_RETURNS_EXPLAINER =
	'Shows in Earned and the Income tab, and as Returns in the Investments card.';

/** What picking a category of this kind does to its transactions, in plain words. */
export const CATEGORY_KIND_EFFECT: Record<CategoryKind, string> = {
	expense: 'Counts as spending',
	income: 'Counts as income · not in spending',
	investment: 'Counts as investment · not in spending'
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

interface GroupableCategory {
	id: string;
	parentId: string | null;
	kind: CategoryKind | null;
	sortOrder: number;
}

export interface KindGroup<T extends GroupableCategory> {
	kind: CategoryKind;
	parents: (T & { children: (T & { effectiveKind: CategoryKind })[] })[];
}

/**
 * Split a category list into kind groups (expense → income → investment), dropping empty
 * ones. Top-level categories go by their own kind; a subcategory stays under its parent even
 * when it overrides the kind, and carries its `effectiveKind` so the UI can mark it.
 * Parents and children are ordered by `sortOrder`.
 */
export function groupCategoriesByKind<T extends GroupableCategory>(
	categories: T[]
): KindGroup<T>[] {
	const bySort = (a: T, b: T) => a.sortOrder - b.sortOrder;
	const parents = categories.filter((c) => c.parentId === null).sort(bySort);
	return CATEGORY_KINDS.map((kind) => ({
		kind,
		parents: parents
			.filter((p) => effectiveKind(p) === kind)
			.map((p) => ({
				...p,
				children: categories
					.filter((c) => c.parentId === p.id)
					.sort(bySort)
					.map((c) => ({ ...c, effectiveKind: effectiveKind(c, p) }))
			}))
	})).filter((g) => g.parents.length > 0);
}

/**
 * Effective kind of a transaction's category label, or `null` when no category row has that
 * name (an unmapped bank label: it counts as spending, but the UI has nothing to explain).
 */
export function kindOfLabel(
	label: string | null | undefined,
	categories: { id: string; name: string; parentId: string | null; kind: CategoryKind | null }[]
): CategoryKind | null {
	if (!label) return null;
	const cat = categories.find((c) => c.name === label);
	if (!cat) return null;
	const parent = cat.parentId ? categories.find((c) => c.id === cat.parentId) : null;
	return effectiveKind(cat, parent);
}

/** Bucket label for transactions whose effective category is null / unknown. */
export const UNCATEGORIZED_LABEL = 'Uncategorized';

/** How many of the top categories (by spend) the timeline pre-selects. */
export const TIMELINE_DEFAULT_SERIES = 5;

import type { CategoryKind } from '../constants/categories';

/**
 * Categories every new workspace starts with (seed-owner.ts and "Create workspace").
 * Users rename, recolour or delete them freely afterwards.
 */
export const DEFAULT_CATEGORIES: ReadonlyArray<{
	name: string;
	color: string;
	kind: CategoryKind;
}> = [
	{ name: 'Restaurants', color: '#f97316', kind: 'expense' },
	{ name: 'Coffee', color: '#a16207', kind: 'expense' },
	{ name: 'Groceries', color: '#16a34a', kind: 'expense' },
	{ name: 'Transport', color: '#2563eb', kind: 'expense' },
	{ name: 'Travel', color: '#7c3aed', kind: 'expense' },
	{ name: 'Sports', color: '#0891b2', kind: 'expense' },
	{ name: 'Health', color: '#dc2626', kind: 'expense' },
	{ name: 'Subscriptions', color: '#9333ea', kind: 'expense' },
	{ name: 'Transfers', color: '#6b7280', kind: 'expense' },
	{ name: 'Savings', color: '#15803d', kind: 'investment' },
	{ name: 'Shopping', color: '#db2777', kind: 'expense' },
	{ name: 'Utilities', color: '#b45309', kind: 'expense' },
	{ name: 'Income', color: '#059669', kind: 'income' },
	{ name: 'Other', color: '#78716c', kind: 'expense' }
];

/** Rows for `db.insert(categories)` seeding a workspace's defaults. */
export function defaultCategoryRows(workspaceId: string) {
	return DEFAULT_CATEGORIES.map((c, sortOrder) => ({ workspaceId, ...c, sortOrder }));
}

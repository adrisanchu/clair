import type { CategoryKind } from '$lib/constants/categories.js';

export type AccountVisibility = 'private' | 'stats_only' | 'full';

export interface CategoryRow {
	id: string;
	workspaceId: string;
	parentId: string | null;
	name: string;
	color: string;
	/** Reporting kind; null on a subcategory = same as its parent (see effectiveKind). */
	kind: CategoryKind | null;
	sortOrder: number;
	createdAt: Date | string;
}

/** One node in a batch category reorder/re-nest request. */
export interface CategoryReorderItem {
	id: string;
	parentId: string | null;
	sortOrder: number;
}

export interface CostGroupRow {
	id: string;
	workspaceId: string;
	name: string;
	color: string;
	sortOrder: number;
	createdAt: Date | string;
}

export interface Account {
	id: string;
	displayName: string;
	accountType: 'bank' | 'cash';
	bankProfileId: string | null;
	ibanLast4: string | null;
	currency: string;
	status: string | null;
	visibility: AccountVisibility;
	isOwner: boolean;
	/** Native-currency balance (in `currency`). */
	currentBalance: number;
	/** EUR value of the balance (cost basis on foreign accounts). */
	balanceEur: number;
	/** Some foreign rows have no EUR value yet, so `balanceEur` is incomplete. */
	eurPartial: boolean;
	/** EUR moved into investment-kind categories from this account (purchases − sales); 0 if none. */
	netInvested?: number;
	txCount: number;
	lastUploadedAt: Date | string | null;
	/** Bank sync (Enable Banking) state for the card's status line; absent = not loaded. */
	bankSync?: BankSyncBadge;
}

/** Mirrors `BankSyncBadge` in server/bank-sync/sync.ts (dates arrive as Date or ISO string). */
export type BankSyncBadge =
	| {
			state: 'synced' | 'attention';
			aspspName: string;
			product: string | null;
			lastSyncedAt: Date | string | null;
			daysLeft: number | null;
			needsReconnect: boolean;
	  }
	| { state: 'available' }
	| { state: 'none' };

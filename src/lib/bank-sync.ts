import { CASH_ACCOUNT_TYPE_LABELS } from '$lib/constants/bank-sync';

// Display helpers for bank accounts read through bank sync, shared by the server and the UI.

/** "CUENTA NÓMINA" → "Cuenta Nómina". Banks send product names in capitals or as typed. */
export function prettyProduct(product: string | null | undefined): string | null {
	const p = product?.trim();
	if (!p) return null;
	if (p !== p.toUpperCase()) return p; // already mixed case: keep the bank's spelling
	return p
		.toLocaleLowerCase('es')
		.replace(/(^|\s)(\p{L})/gu, (_, sp, c) => sp + c.toLocaleUpperCase('es'));
}

/** The best name for a bank account: its product, else its details, else its type. */
export function bankAccountTitle(a: {
	product?: string | null;
	details?: string | null;
	cashAccountType?: string | null;
}): string {
	return (
		prettyProduct(a.product) ??
		a.details?.trim() ??
		(a.cashAccountType ? CASH_ACCOUNT_TYPE_LABELS[a.cashAccountType] : undefined) ??
		'Account'
	);
}

/** The type label when it adds something the title doesn't already say. */
export function cashAccountTypeLabel(code: string | null | undefined): string | null {
	return code ? (CASH_ACCOUNT_TYPE_LABELS[code] ?? null) : null;
}

// Enable Banking API objects, field names exactly as documented
// (https://enablebanking.com/docs/api/reference/). Only the fields Clair reads are typed;
// banks fill them unevenly, so nearly everything is optional.

export interface EbAmount {
	currency: string;
	amount: string; // decimal string
}

export interface EbParty {
	name?: string | null;
}

export interface EbAccountId {
	iban?: string | null;
	other?: { identification?: string; scheme_name?: string } | null;
}

export type EbTransactionStatus = 'BOOK' | 'CNCL' | 'HOLD' | 'OTHR' | 'PDNG' | 'RJCT' | 'SCHD';

export interface EbTransaction {
	entry_reference?: string | null;
	merchant_category_code?: string | null;
	transaction_amount: EbAmount;
	creditor?: EbParty | null;
	creditor_account?: EbAccountId | null;
	debtor?: EbParty | null;
	debtor_account?: EbAccountId | null;
	bank_transaction_code?: {
		description?: string | null;
		code?: string | null;
		sub_code?: string | null;
	} | null;
	credit_debit_indicator: 'CRDT' | 'DBIT';
	status: EbTransactionStatus;
	booking_date?: string | null; // yyyy-MM-dd
	value_date?: string | null;
	transaction_date?: string | null;
	balance_after_transaction?: EbAmount | null;
	reference_number?: string | null;
	remittance_information?: string[] | null;
	exchange_rate?: {
		unit_currency?: string | null;
		exchange_rate?: string | null;
		rate_type?: string | null;
		instructed_amount?: EbAmount | null;
	} | null;
	note?: string | null;
	transaction_id?: string | null; // not stable between calls: never a key
}

export interface EbTransactionsPage {
	transactions: EbTransaction[];
	continuation_key?: string | null;
}

export interface EbAccount {
	uid?: string;
	account_id?: EbAccountId | null;
	name?: string | null;
	details?: string | null;
	product?: string | null;
	currency?: string | null;
	cash_account_type?: string | null;
	identification_hash?: string | null;
}

export interface EbBalance {
	name: string;
	balance_amount: EbAmount;
	balance_type: string; // CLAV, CLBD, ITAV, ITBD, XPCD, …
	last_change_date_time?: string | null;
	reference_date?: string | null; // yyyy-MM-dd
}

export interface EbAspsp {
	name: string;
	country: string;
	logo?: string | null;
	psu_types?: string[];
	maximum_consent_validity?: number | null; // seconds
	beta?: boolean;
}

export interface EbStartAuthResponse {
	url: string;
	authorization_id: string;
}

export interface EbSessionCreated {
	session_id: string;
	accounts: EbAccount[];
	aspsp: { name: string; country: string };
	access: { valid_until: string };
}

export type EbSessionStatus =
	| 'AUTHORIZED'
	| 'CANCELLED'
	| 'CLOSED'
	| 'EXPIRED'
	| 'INVALID'
	| 'PENDING_AUTHORIZATION'
	| 'RETURNED_FROM_BANK'
	| 'REVOKED';

export interface EbSession {
	status: EbSessionStatus;
	accounts: string[];
	accounts_data?: { uid: string; identification_hash?: string | null }[];
	access?: { valid_until: string };
	aspsp?: { name: string; country: string };
}

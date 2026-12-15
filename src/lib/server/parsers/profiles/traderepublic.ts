import type { BankParserProfile, NormalizedTransaction, SecurityDetails } from '../types.js';
import type { SecurityEvent } from '$lib/constants/securities.js';

export const traderepublic: BankParserProfile = {
	fileType: 'csv',
	bankProfileId: 'traderepublic',
	displayName: 'Trade Republic',
	encoding: 'utf-8',
	delimiter: ',',
	skipRows: 0,
	// `date` is the local booking day; `datetime` is UTC and can fall on the day before.
	// normalizeTradeRepublic() adds the time of day.
	dateColumn: 'date',
	dateFormat: 'yyyy-MM-dd',
	valueDateColumn: null,
	// Gross amount. Fee and tax come apart, both signed: net = amount + fee + tax.
	amountColumn: 'amount',
	decimalSeparator: '.',
	debitColumn: null,
	creditColumn: null,
	descriptionColumn: 'description',
	currencyColumn: 'currency',
	localAmountColumn: null, // only filled on foreign dividends — see normalizeTradeRepublic()
	balanceColumn: null, // no running balance in the export — the user enters it on upload
	feeColumn: 'fee',
	taxColumn: 'tax',
	statusColumn: null, // all exported rows are posted
	typeColumn: 'type',
	transferTypes: [], // every TRANSFER_* type — see normalizeTradeRepublic()
	fxCandidateTypes: [],
	externalIdColumn: 'transaction_id',
	// CASH / TRADING: the bank's own split, not a spending category.
	ignoredColumns: ['category'],
	additionalColumns: [
		'datetime',
		'asset_class',
		'name',
		'symbol',
		'shares',
		'price',
		'original_amount',
		'original_currency',
		'counterparty_name',
		'counterparty_iban'
	]
};

/** Columns that identify a Trade Republic CSV, unquoted (the export quotes every field). */
export const TRADEREPUBLIC_HEADER_FINGERPRINT =
	'datetime,date,account_type,category,type,asset_class,name,symbol,shares,price,amount,fee,tax,currency,transaction_id';

const SECURITY_EVENT_BY_TYPE: Record<string, SecurityEvent> = {
	BUY: 'buy',
	SELL: 'sell',
	DIVIDEND: 'dividend'
};

const EVENT_LABEL: Record<SecurityEvent, string | null> = {
	buy: 'Buy trade',
	sell: 'Sell trade',
	dividend: 'Dividend',
	other: null // keep the bank's own wording
};

const UUID = /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi;
const IBAN = /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g;

/** The time zone the bank books in; `date` agrees with it. */
const BOOKING_TIME_ZONE = 'Europe/Madrid';

/**
 * Local wall clock of a UTC timestamp, stored as UTC like every other parsed date. Keeps `day`
 * as it is when the timestamp is missing, unreadable or on another day.
 */
function withLocalTime(day: Date, utcTimestamp: string | undefined): Date {
	const instant = new Date(utcTimestamp?.trim() || NaN);
	if (isNaN(instant.getTime())) return day;
	// sv-SE formats as "yyyy-MM-dd HH:mm:ss".
	const wallClock = instant.toLocaleString('sv-SE', { timeZone: BOOKING_TIME_ZONE });
	const local = new Date(`${wallClock.replace(' ', 'T')}Z`);
	return local.toISOString().slice(0, 10) === day.toISOString().slice(0, 10) ? local : day;
}

function positiveNumber(raw: string | undefined): number | null {
	const n = Math.abs(parseFloat(raw?.trim() ?? ''));
	return Number.isFinite(n) && n > 0 ? n : null;
}

function readSecurity(raw: Record<string, string>, type: string): SecurityDetails | null {
	const isin = raw['symbol']?.trim() || null;
	const name = raw['name']?.trim() || isin;
	const eventType = SECURITY_EVENT_BY_TYPE[type];
	// `name` alone is not a security: on a transfer it holds the other party.
	if (!name || (!isin && !eventType)) return null;
	return {
		eventType: eventType ?? 'other',
		isin,
		name,
		assetClass: raw['asset_class']?.trim() || null,
		shares: positiveNumber(raw['shares']),
		price: positiveNumber(raw['price'])
	};
}

/**
 * Trade Republic adjustments the generic normalizer can't express: local time, readable
 * descriptions (the export's carry UUIDs and full IBANs), the security behind a trade or
 * dividend, the other party of a transfer, and the original amount of a foreign dividend.
 */
export function normalizeTradeRepublic(
	row: NormalizedTransaction,
	raw: Record<string, string>
): NormalizedTransaction {
	const type = row.rawType ?? '';
	const isTransfer = type.startsWith('TRANSFER_');
	const security = readSecurity(raw, type);
	const counterpartyName = isTransfer ? raw['counterparty_name']?.trim() || null : null;
	const ibanLast4 = raw['counterparty_iban']?.trim().slice(-4) || null;

	let description = row.description
		.replace(UUID, '')
		.replace(IBAN, (iban) => `··${iban.slice(-4)}`)
		.replace(/\s+/g, ' ')
		.trim();
	const eventLabel = security && EVENT_LABEL[security.eventType];
	if (security && eventLabel) description = `${eventLabel} · ${security.name}`;
	else if (type === 'INTEREST_PAYMENT') description = 'Interest payment';
	else if (type === 'REFERRAL') description = 'Referral reward';
	else if (counterpartyName) {
		const direction = row.amount < 0 ? 'to' : 'from';
		description = `Transfer ${direction} ${counterpartyName}${ibanLast4 ? ` (··${ibanLast4})` : ''}`;
	}

	const originalAmount = positiveNumber(raw['original_amount']);
	const originalCurrency = raw['original_currency']?.trim();

	return {
		...row,
		accountingDate: withLocalTime(row.accountingDate, raw['datetime']),
		description,
		isTransferCandidate: row.isTransferCandidate || isTransfer,
		security,
		counterpartyName,
		counterpartyIbanLast4: ibanLast4,
		...(originalAmount !== null && originalCurrency
			? { amountOriginal: originalAmount, currencyOriginal: originalCurrency }
			: {})
	};
}

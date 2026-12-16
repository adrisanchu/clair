#!/usr/bin/env tsx
/**
 * Trade Republic parser test (quoted CSV, dot decimals, gross amounts with fee and tax apart).
 *
 * Goes through the real `uploadAndParse` entry point with no profile hint. The first part uses the
 * real export (counts and totals only: it holds personal data); the second uses invented rows for
 * what that export doesn't contain.
 *
 * Run: TSX_TSCONFIG_PATH=tests/_shims/tsconfig.tsx.json npx tsx tests/traderepublic_parser/run.ts
 */
import { readFileSync } from 'fs';
import { fixturePath } from '../fixtures.js';

const { uploadAndParse, detectFileDirection } =
	await import('../../src/lib/server/parsers/index.js');

const FIXTURE = 'traderepublic_eur_full-history.csv';
// Pinned to the fixture — update if it is replaced.
const EXPECTED = { rows: 23, net: 4542.44, fee: 10, tax: 5.58, transfers: 6 };

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
	if (!ok) failures++;
	console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
}
const near = (a: number, b: number) => Math.abs(a - b) < 0.00005;
const parse = (content: string | Buffer, name = FIXTURE) =>
	uploadAndParse(new File([content as BlobPart], name, { type: 'text/csv' }), null);

// ── Real export ───────────────────────────────────────────────────────────
console.log(`\n${FIXTURE}`);
const { profileId, result } = await parse(readFileSync(fixturePath(FIXTURE)));
const { rows, errors, skippedCount, detectionMeta, columnMappings } = result;
const sum = (f: (r: (typeof rows)[number]) => number) => rows.reduce((s, r) => s + f(r), 0);

check('auto-detected despite the quoted header', profileId === 'traderepublic', `got ${profileId}`);
check('strict profile used (no adaptive fallback)', detectionMeta === null);
check(`parses ${EXPECTED.rows} rows`, rows.length === EXPECTED.rows, `got ${rows.length}`);
check('nothing skipped, no errors', skippedCount === 0 && errors.length === 0, errors[0] ?? '');
check(
	'net amounts add up to the cash balance',
	near(
		sum((r) => r.amount),
		EXPECTED.net
	)
);
check(
	'fees split out',
	near(
		sum((r) => r.fee),
		EXPECTED.fee
	)
);
check(
	'tax split out',
	near(
		sum((r) => r.tax ?? 0),
		EXPECTED.tax
	)
);
check('file is oldest-first', detectFileDirection(rows) === 'asc');
check(
	'CASH/TRADING is not read as a category',
	rows.every((r) => r.category === null)
);
check('no enrichment column is offered', columnMappings.length === 0);
check(
	"the bank's id is not mistaken for Clair's",
	rows.every((r) => r.internalId === null)
);
check(
	'every row has a unique bank id',
	new Set(rows.map((r) => r.externalId)).size === rows.length
);
check(
	'no full IBAN or UUID in any description',
	!rows.some((r) => /[A-Z]{2}\d{14,}|[0-9a-f]{8}-[0-9a-f]{4}/.test(r.description))
);

const transfers = rows.filter((r) => r.isTransferCandidate);
check(
	'transfers flagged, and only them',
	transfers.length === EXPECTED.transfers &&
		transfers.every((r) => r.rawType?.startsWith('TRANSFER_'))
);
check(
	'transfers keep name and last 4 IBAN digits',
	transfers.every((r) => r.counterpartyName && /^\d{4}$/.test(r.counterpartyIbanLast4 ?? ''))
);

const trades = rows.filter((r) => r.security && r.security.eventType !== 'dividend');
check(
	'shares × price matches the gross amount of every trade',
	trades.length === 11 &&
		trades.every((r) => {
			const gross = Math.abs(r.amount + r.fee + (r.tax ?? 0));
			return Math.abs(r.security!.shares! * r.security!.price! - gross) < 0.005;
		})
);
check('no security on cash rows', rows.filter((r) => r.security).length === 14);

// ── Invented rows ─────────────────────────────────────────────────────────
console.log('\nInvented rows');
const HEADER =
	'"datetime","date","account_type","category","type","asset_class","name","symbol","shares","price","amount","fee","tax","currency","original_amount","original_currency","fx_rate","description","transaction_id","counterparty_name","counterparty_iban","payment_reference","mcc_code"';
let n = 0;
function line(cells: Record<string, string>): string {
	const base: Record<string, string> = {
		account_type: 'DEFAULT',
		category: 'CASH',
		currency: 'EUR',
		transaction_id: `id-${++n}`
	};
	return HEADER.replaceAll('"', '')
		.split(',')
		.map((h) => `"${cells[h] ?? base[h] ?? ''}"`)
		.join(',');
}
const { result: fake } = await parse(
	[
		HEADER,
		line({
			datetime: '2026-11-30T23:05:13.892476Z',
			date: '2026-12-01',
			type: 'TRANSFER_INSTANT_INBOUND',
			name: 'LAURA GOMEZ',
			amount: '1000.000000',
			description: 'Incoming transfer from LAURA GOMEZ (ES0000000000000000001234)',
			counterparty_name: 'LAURA GOMEZ',
			counterparty_iban: 'ES0000000000000000001234'
		}),
		line({
			datetime: '2026-07-01T10:00:00Z',
			date: '2026-07-01',
			type: 'TRANSFER_OUTBOUND',
			amount: '-50.00',
			description: 'Outgoing transfer',
			counterparty_name: 'LAURA GOMEZ',
			counterparty_iban: 'ES0000000000000000001234'
		}),
		line({
			datetime: '2026-07-02T10:00:00Z',
			date: '2026-07-02',
			type: 'DIVIDEND',
			asset_class: 'STOCK',
			name: 'Acme',
			symbol: 'US0000000001',
			shares: '6.0000000000',
			amount: '1.750000',
			tax: '-0.54',
			original_amount: '1.92',
			original_currency: 'USD',
			fx_rate: '0.911162',
			description: 'Cash Dividend for ISIN US0000000001'
		}),
		line({
			datetime: '2026-07-03T10:00:00Z',
			date: '2026-07-03',
			type: 'SELL',
			asset_class: 'STOCK',
			name: 'Acme',
			symbol: 'US0000000001',
			shares: '-5.0000000000',
			price: '260.0000000000',
			amount: '1300.00',
			fee: '-1.00',
			tax: '-20.00',
			description: 'Sell trade US0000000001 ACME, quantity: 5'
		}),
		line({
			datetime: '2026-07-04T10:00:00Z',
			date: '2026-07-04',
			type: 'INTEREST_PAYMENT',
			amount: '7.00',
			tax: '1.25',
			description: 'Interest payment for payout collection 00000000-1111-2222-3333-444444444444'
		}),
		line({
			datetime: 'nonsense',
			date: '2026-07-05',
			type: 'SOMETHING_NEW',
			amount: '-3.00',
			description: 'Odd one 00000000-1111-2222-3333-444444444444 to ES0000000000000000001234'
		})
	].join('\n'),
	'fake.csv'
);
const [inbound, outbound, dividend, sell, interest, odd] = fake.rows;
const iso = (r: (typeof fake.rows)[number]) => r.accountingDate.toISOString().slice(0, 19);

check('local booking day and time, not UTC', iso(inbound) === '2026-12-01T00:05:13', iso(inbound));
check('summer time too', iso(outbound) === '2026-07-01T12:00:00', iso(outbound));
check('unreadable timestamp keeps the day', iso(odd) === '2026-07-05T00:00:00', iso(odd));
check(
	'incoming transfer reads well',
	inbound.description === 'Transfer from LAURA GOMEZ (··1234)',
	inbound.description
);
check(
	'outgoing transfer flagged and labelled',
	outbound.isTransferCandidate && outbound.description === 'Transfer to LAURA GOMEZ (··1234)',
	outbound.description
);
check('a transfer has no security', inbound.security === null);
check('dividend: net of tax', near(dividend.amount, 1.21) && near(dividend.tax!, 0.54));
check(
	'dividend: original currency kept',
	dividend.amountOriginal === 1.92 && dividend.currencyOriginal === 'USD'
);
check(
	'dividend: readable',
	dividend.description === 'Dividend · Acme' && dividend.security?.shares === 6
);
check('sell: net of fee and tax', near(sell.amount, 1279) && sell.fee === 1 && sell.tax === 20);
check(
	'sell: shares stored positive',
	sell.security?.eventType === 'sell' && sell.security.shares === 5 && sell.security.price === 260
);
check('tax refund adds to the amount', near(interest.amount, 8.25) && near(interest.tax!, -1.25));
check('interest: id dropped', interest.description === 'Interest payment');
check(
	'unknown type: ids masked, rest kept',
	odd.description === 'Odd one to ··1234',
	odd.description
);

console.log('');
if (failures > 0) {
	console.log(` ${failures} assertion(s) FAILED ✗`);
	process.exit(1);
}
console.log(' All assertions passed ✓\n');

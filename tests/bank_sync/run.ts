#!/usr/bin/env tsx
/**
 * Bank sync (Enable Banking) — pure unit tests, no DB, no network.
 *
 *  A. signJwt: RS256, kid = App ID, the documented claims, ≤ 24 h, base64url.
 *  B. Secret encryption round trip; a wrong key fails; PEM validation.
 *  C. toNormalized for Bankinter and CaixaBank, on synthetic rows shaped like the documented
 *     schema (real responses replace them once recorded — see parsers/README "API sources").
 *  D. pickBalance follows the bank's preference (booked balances first).
 *  E. Account titles from what Bankinter really sends (product, cash_account_type).
 *
 * Run: TSX_TSCONFIG_PATH=tests/_shims/tsconfig.tsx.json npx tsx tests/bank_sync/run.ts
 */
import { createVerify, generateKeyPairSync, randomBytes } from 'node:crypto';
import { signJwt } from '../../src/lib/server/bank-sync/client.js';
import {
	decryptSecret,
	encryptSecret,
	normalizePrivateKeyPem
} from '../../src/lib/server/bank-sync/crypto.js';
import { API_HINTS, DEFAULT_HINTS, pickBalance } from '../../src/lib/server/bank-sync/hints.js';
import {
	normalizeAll,
	skipReason,
	toNormalized
} from '../../src/lib/server/bank-sync/normalize.js';
import type { EbTransaction } from '../../src/lib/server/bank-sync/types.js';
import { CARD_STATEMENT_PATTERN } from '../../src/lib/constants/bank-sync.js';
import { mccLabel } from '../../src/lib/constants/mcc.js';
import { bankAccountTitle, cashAccountTypeLabel, prettyProduct } from '../../src/lib/bank-sync.js';

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
	if (!ok) failures++;
	console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? `  (${detail})` : ''}`);
}

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const APP_ID = '0b5e4c1e-3c0f-4d56-9a53-0f6f2c8f7f11';

// ── A. JWT ──────────────────────────────────────────────────────────────────
console.log('\nA. signJwt');
{
	const now = Date.UTC(2026, 11, 27, 10, 0, 0);
	const jwt = signJwt({ appId: APP_ID, privateKeyPem: pem }, now);
	const [h, b, sig] = jwt.split('.');
	const header = JSON.parse(Buffer.from(h, 'base64url').toString());
	const body = JSON.parse(Buffer.from(b, 'base64url').toString());
	check('three base64url parts, no padding or +/', !/[=+/]/.test(jwt) && !!sig);
	check(
		'header: RS256, JWT, kid = App ID',
		header.alg === 'RS256' && header.typ === 'JWT' && header.kid === APP_ID
	);
	check('iss / aud', body.iss === 'enablebanking.com' && body.aud === 'api.enablebanking.com');
	check(
		'iat = now, exp within 24 h',
		body.iat === now / 1000 && body.exp > body.iat && body.exp - body.iat <= 86400
	);
	const verified = createVerify('RSA-SHA256')
		.update(`${h}.${b}`)
		.verify(publicKey, Buffer.from(sig, 'base64url'));
	check('signature verifies with the public key', verified);
}

// ── B. Encryption ───────────────────────────────────────────────────────────
console.log('\nB. secret encryption');
{
	const key = randomBytes(32);
	const stored = encryptSecret(pem, key);
	check('stored as iv.tag.ciphertext', stored.split('.').length === 3);
	check('round trip', decryptSecret(stored, key) === pem);
	check('two encryptions differ (random IV)', encryptSecret(pem, key) !== stored);
	let threw = false;
	try {
		decryptSecret(stored, randomBytes(32));
	} catch {
		threw = true;
	}
	check('a wrong key fails', threw);
	check(
		'PEM accepted and normalised',
		normalizePrivateKeyPem(`  ${pem.replace(/\n/g, '\r\n')}  `) === pem.trim() + '\n'
	);
	let rejected = false;
	try {
		normalizePrivateKeyPem('not a key');
	} catch {
		rejected = true;
	}
	check('garbage rejected', rejected);
}

// ── C. toNormalized ─────────────────────────────────────────────────────────
console.log('\nC. toNormalized — Bankinter');
const tx = (t: Partial<EbTransaction>): EbTransaction => ({
	transaction_amount: { currency: 'EUR', amount: '10.00' },
	credit_debit_indicator: 'DBIT',
	status: 'BOOK',
	booking_date: '2026-12-01',
	...t
});
{
	const h = API_HINTS.bankinter_es;
	const bill = toNormalized(
		tx({
			entry_reference: 'BK-0001',
			transaction_amount: { currency: 'EUR', amount: '54.30' },
			booking_date: '2026-12-02',
			value_date: '2026-12-03',
			remittance_information: ['RECIBO /IBERDROLA CLIENTES', 'REF 998877'],
			creditor: { name: 'IBERDROLA CLIENTES SAU' },
			creditor_account: { iban: 'ES12 3456 7890 1234 5678 9012' },
			balance_after_transaction: { currency: 'EUR', amount: '1200.50' }
		}),
		0,
		h
	)!;
	check('debit is negative', bill.amount === -54.3);
	check(
		'booking date at UTC midnight',
		bill.accountingDate.toISOString() === '2026-12-02T00:00:00.000Z'
	);
	check('value date kept', bill.valueDate?.toISOString().slice(0, 10) === '2026-12-03');
	check('description = first remittance line', bill.description === 'RECIBO /IBERDROLA CLIENTES');
	check('other lines → notes', bill.notes === 'REF 998877');
	check('providerRef = entry_reference', bill.providerRef === 'BK-0001');
	check('counterparty = creditor on a debit', bill.counterpartyName === 'IBERDROLA CLIENTES SAU');
	check('only the last 4 IBAN digits', bill.counterpartyIbanLast4 === '9012');
	check('running balance from balance_after_transaction', bill.runningBalance === 1200.5);
	check('no externalId (kept for files)', bill.externalId === null);

	const payslip = toNormalized(
		tx({
			credit_debit_indicator: 'CRDT',
			transaction_amount: { currency: 'EUR', amount: '2500.00' },
			remittance_information: ['TRANSF NOMIN /ACME SA'],
			debtor: { name: 'ACME SA' },
			bank_transaction_code: { code: 'RCDT', sub_code: 'ESCT' }
		}),
		1,
		h
	)!;
	check(
		'payslip: credit positive, counterparty = debtor',
		payslip.amount === 2500 && payslip.counterpartyName === 'ACME SA'
	);
	check(
		'payslip: income wording beats the credit-transfer code',
		payslip.isTransferCandidate === false
	);

	const own = toNormalized(
		tx({
			credit_debit_indicator: 'CRDT',
			transaction_amount: { currency: 'EUR', amount: '300' },
			remittance_information: ['APORTACION AHORRO'],
			bank_transaction_code: { code: 'RCDT' }
		}),
		2,
		h
	)!;
	check('credit transfer code → transfer candidate', own.isTransferCandidate === true);

	const pending = toNormalized(
		tx({
			status: 'PDNG',
			booking_date: null,
			transaction_date: '2026-12-05',
			remittance_information: ['COMPRA TARJ. MERCADONA'],
			balance_after_transaction: { currency: 'EUR', amount: '5' }
		}),
		3,
		h
	)!;
	check(
		'PDNG → pending, dated by transaction_date',
		pending.status === 'pending' && pending.accountingDate.toISOString().startsWith('2026-12-05')
	);
	check('pending rows carry no running balance', pending.runningBalance === null);
	check('no entry_reference → providerRef null', pending.providerRef === null);

	check('CNCL dropped', toNormalized(tx({ status: 'CNCL' }), 4, h) === null);
	check('RJCT dropped', toNormalized(tx({ status: 'RJCT' }), 5, h) === null);
	check('no date dropped', toNormalized(tx({ booking_date: null }), 6, h) === null);
	check('normalizeAll filters', normalizeAll([tx({}), tx({ status: 'RJCT' })], h).length === 1);

	const noText = toNormalized(tx({ creditor: { name: 'AMAZON EU' } }), 7, h)!;
	check('no remittance → counterparty name', noText.description === 'AMAZON EU');

	const fx = toNormalized(
		tx({
			transaction_amount: { currency: 'EUR', amount: '92.10' },
			remittance_information: ['COMPRA TARJ. AMAZON US'],
			exchange_rate: { instructed_amount: { currency: 'USD', amount: '100.00' } }
		}),
		8,
		h
	)!;
	check(
		'foreign payment: original amount/currency, same sign',
		fx.amountOriginal === -100 && fx.currencyOriginal === 'USD' && fx.amount === -92.1
	);
	check('fee is 0 (net amount only)', fx.fee === 0);
}

console.log('\nC. toNormalized — CaixaBank');
{
	const h = API_HINTS.caixabank_es;
	const card = toNormalized(
		tx({
			remittance_information: [
				'COMPRA EN SUPERMERCADOS CONDIS BARCELONA',
				'Fecha de operación: 01-12-2026'
			],
			note: 'cena'
		}),
		0,
		h
	)!;
	check(
		'description kept whole (the export truncates to ~17)',
		card.description === 'COMPRA EN SUPERMERCADOS CONDIS BARCELONA'
	);
	check('"Fecha de operación" noise dropped, PSU note kept', card.notes === 'cena');
	const bizum = toNormalized(
		tx({ remittance_information: ['BIZUM ENVIADO', 'Para Laura, cena viernes'] }),
		1,
		h
	)!;
	check('context line → notes', bizum.notes === 'Para Laura, cena viernes');
	const dflt = toNormalized(tx({ remittance_information: ['A', 'B'] }), 2, DEFAULT_HINTS)!;
	check('default hints join every line', dflt.description === 'A B');
}

// ── D. pickBalance ──────────────────────────────────────────────────────────
console.log('\nD. pickBalance');
{
	const bal = (balance_type: string, amount: string, reference_date: string | null = null) => ({
		name: balance_type,
		balance_type,
		balance_amount: { currency: 'EUR', amount },
		reference_date
	});
	const pref = API_HINTS.bankinter_es.balancePreference;
	const picked = pickBalance([bal('ITAV', '900'), bal('CLBD', '1000.25', '2026-12-26')], pref);
	check(
		'booked closing balance wins over available',
		picked?.amount === 1000.25 && picked.asOf === '2026-12-26' && picked.currency === 'EUR'
	);
	check('falls back down the list', pickBalance([bal('ITAV', '5')], pref)?.amount === 5);
	check('none usable → null', pickBalance([bal('XXXX', '1')], pref) === null);
}

// ── E. Account titles ───────────────────────────────────────────────────────
console.log('\nE. account titles');
{
	// Bankinter, recorded 2026-12-28: product filled, details/usage null, name = the holder.
	check('capitals become title case', prettyProduct('CUENTA NÓMINA') === 'Cuenta Nómina');
	check(
		"mixed case is the bank's spelling",
		prettyProduct('Cuenta Inteligente Promoción') === 'Cuenta Inteligente Promoción'
	);
	check('empty product → null', prettyProduct('  ') === null && prettyProduct(null) === null);
	check(
		'title: product first',
		bankAccountTitle({ product: 'CUENTA NÓMINA', cashAccountType: 'CACC' }) === 'Cuenta Nómina'
	);
	check(
		'title: details, then type',
		bankAccountTitle({ details: 'Ahorro' }) === 'Ahorro' &&
			bankAccountTitle({ cashAccountType: 'SVGS' }) === 'Savings account'
	);
	check('title: nothing known → "Account"', bankAccountTitle({}) === 'Account');
	check(
		'type label',
		cashAccountTypeLabel('CACC') === 'Current account' && cashAccountTypeLabel('ZZZZ') === null
	);
}

// ── G. Redsys remittance marker ─────────────────────────────────────────────
console.log('\nG. remittance marker');
{
	const h = API_HINTS.bankinter_es;
	const debit = toNormalized(
		tx({ remittance_information: ['/TXT/D|TRANS INM/ ADRIAN SANCHEZ', '/TXT/D|extra'] }),
		0,
		h
	)!;
	check(
		'"/TXT/D|" stripped from the description and notes',
		debit.description === 'TRANS INM/ ADRIAN SANCHEZ' && debit.notes === 'extra'
	);
	const credit = toNormalized(
		tx({ credit_debit_indicator: 'CRDT', remittance_information: ['/TXT/H|AJUSTE DE SALDO'] }),
		1,
		h
	)!;
	check('"/TXT/H|" stripped on credits', credit.description === 'AJUSTE DE SALDO');
	const plain = toNormalized(tx({ remittance_information: ['A /TXT/D| inside'] }), 2, h)!;
	check('only a leading marker is touched', plain.description === 'A /TXT/D| inside');
	check(
		'still a transfer candidate without the prefix',
		toNormalized(tx({ remittance_information: ['/TXT/D|TRANS INM/ X'] }), 3, h)!.isTransferCandidate
	);
}

// ── H. Revolut ──────────────────────────────────────────────────────────────
console.log('\nH. Revolut');
{
	const h = API_HINTS.revolut_eu;
	const card = toNormalized(
		tx({
			transaction_date: '2026-12-05',
			booking_date: '2026-12-07',
			remittance_information: ['Mercadona']
		}),
		0,
		h
	)!;
	check(
		"dated by when it started (the export's Fecha de inicio)",
		card.accountingDate.toISOString().startsWith('2026-12-05')
	);
	const fx = toNormalized(tx({ remittance_information: ['Exchanged to SEK'] }), 1, h)!;
	check('exchange leg flagged from its description', fx.isFxCandidate && !card.isFxCandidate);
	check(
		'other banks keep the booking date',
		toNormalized(
			tx({ transaction_date: '2026-12-05', booking_date: '2026-12-07' }),
			2,
			API_HINTS.bankinter_es
		)!
			.accountingDate.toISOString()
			.startsWith('2026-12-07')
	);
}

// ── I. Zero-amount rows ─────────────────────────────────────────────────────
console.log('\nI. zero-amount rows');
{
	const zero = tx({
		transaction_amount: { currency: 'EUR', amount: '0.00' },
		remittance_information: ['Uber B.V.*Amsterdam']
	});
	check('a 0 € card check is not imported', toNormalized(zero, 0, API_HINTS.revolut_eu) === null);
	check('…and the preview says why', skipReason(zero) === '0 € card check');
	check('a real row has no skip reason', skipReason(tx({})) === null);
	check('cancelled rows say so', skipReason(tx({ status: 'CNCL' })) === 'Cancelled or rejected');
}

// ── F. Preview helpers ──────────────────────────────────────────────────────
console.log('\nF. preview helpers');
{
	const card = (t: string) => CARD_STATEMENT_PATTERN.test(t);
	check(
		'card statement wording',
		card('LIQUIDACION TARJETA CREDITO 5540') &&
			card('RECIBO VISA CLASICA') &&
			card('Cargo tarjeta de crédito')
	);
	check(
		'ordinary card purchase is not a statement',
		!card('COMPRA TARJ. 5540XXXXXXXX1234 MERCADONA') && !card('RECIBO /IBERDROLA')
	);
	check(
		'MCC labels',
		mccLabel('5411') === 'Supermarkets' &&
			mccLabel('3005') === 'Airlines' &&
			mccLabel('3650') === 'Hotels'
	);
	check('unknown MCC → null', mccLabel('1234') === null && mccLabel(null) === null);
}

console.log(failures === 0 ? '\n✓ all bank sync checks passed' : `\n✗ ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);

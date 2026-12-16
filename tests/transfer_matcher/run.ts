#!/usr/bin/env tsx
/**
 * Transfer matcher rules (pure, invented data). Each case is a pattern found when backtesting the
 * previous detector on real imports: see scripts/backtest-transfers.ts.
 *
 * Run: TSX_TSCONFIG_PATH=tests/_shims/tsconfig.tsx.json npx tsx tests/transfer_matcher/run.ts
 */
import type { MatchLeg, PastLink } from '../../src/lib/server/transfer-matcher.js';

const { matchTransfers, scoreCandidates } =
	await import('../../src/lib/server/transfer-matcher.js');

const { movementDate, formatDay: day } = await import('../../src/lib/datetime.js');

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
	if (!ok) failures++;
	console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
}

const ACCOUNTS = {
	bankinter: {
		accountName: 'Main',
		institutionName: 'Bankinter (ES)',
		accountType: 'bank',
		ibanLast4: '0000'
	},
	caixa: {
		accountName: 'Caixa',
		institutionName: 'CaixaBank (ES)',
		accountType: 'bank',
		ibanLast4: '0000'
	},
	revolut: {
		accountName: 'Rev',
		institutionName: 'Revolut (EU)',
		accountType: 'bank',
		ibanLast4: '0000'
	},
	broker: {
		accountName: 'Broker',
		institutionName: 'MyInvestor (ES)',
		accountType: 'bank',
		ibanLast4: '0000'
	},
	wallet: { accountName: 'Wallet', institutionName: 'Cash', accountType: 'cash', ibanLast4: null }
} as const;

function leg(
	id: string,
	account: keyof typeof ACCOUNTS,
	day: string,
	amount: number,
	description: string,
	extra: Partial<MatchLeg> = {}
): MatchLeg {
	return {
		id,
		bankAccountId: account,
		...ACCOUNTS[account],
		accountingDate: new Date(`${day}T00:00:00Z`),
		valueDate: null,
		amount,
		currency: 'EUR',
		description,
		notes: null,
		counterpartyIbanLast4: null,
		isTransfer: true,
		...extra
	};
}

const plain = { isTransfer: false };
const valued = (day: string) => ({ valueDate: new Date(`${day}T00:00:00Z`) });

/** Links as sorted "out>in" strings, with every leg new unless told otherwise. */
function run(legs: MatchLeg[], newIds?: string[], past: PastLink[] = []) {
	const result = matchTransfers(legs, new Set(newIds ?? legs.map((l) => l.id)), past);
	return {
		links: result.links.map((l) => `${l.outId}>${l.inId}`).sort(),
		suggestions: result.suggestions
	};
}
const eq = (a: string[], b: string[]) => JSON.stringify(a) === JSON.stringify([...b].sort());

console.log('\nOnly one side is flagged');
{
	const legs = [
		leg('out', 'bankinter', '2026-01-13', -800, 'TRANS INM/ Laura Gomez'),
		leg('in', 'broker', '2026-01-13', 800, 'A INVERTIR DE BANKINTER', plain)
	];
	check('new unflagged row links to an older flagged one', eq(run(legs, ['in']).links, ['out>in']));
	check('and the other way round', eq(run(legs, ['out']).links, ['out>in']));
	check('nothing new, nothing linked', run(legs, []).links.length === 0);

	const bare = [legs[0], { ...legs[1], description: 'A INVERTIR' }];
	const r = run(bare, ['in']);
	check('no evidence beyond one flag: suggested, not linked', r.links.length === 0);
	check('the suggestion hangs off the new row', r.suggestions.get('in')?.[0]?.outId === 'out');
	check(
		'past links turn that suggestion into a link',
		eq(
			run(
				bare,
				['in'],
				[
					{
						outAccountId: 'bankinter',
						outDescription: 'TRANS INM/ Laura Gomez',
						inAccountId: 'broker',
						inDescription: 'A INVERTIR'
					}
				]
			).links,
			['out>in']
		)
	);
	check(
		'neither side flagged: not even a suggestion',
		run(legs.map((l) => ({ ...l, isTransfer: false }))).suggestions.size === 0
	);
}

console.log('\nPreconditions');
{
	const out = leg('out', 'bankinter', '2026-01-13', -800, 'TRANS /Laura Gomez (Caixa');
	const none = (inn: MatchLeg) => {
		const r = run([out, inn]);
		return r.links.length === 0 && r.suggestions.size === 0;
	};
	const ok = leg('in', 'caixa', '2026-01-13', 800, 'TRANSFER', { notes: 'LAURA GOMEZ' });
	check('baseline pair links', eq(run([out, ok]).links, ['out>in']));
	check('different currency never pairs', none({ ...ok, currency: 'SEK' }));
	check('same account never pairs', none({ ...ok, bankAccountId: 'bankinter' }));
	check('different amount never pairs', none({ ...ok, amount: 799.99 }));
	check('same sign never pairs', none({ ...ok, amount: -800 }));
	check('4 days apart never pairs', none({ ...ok, accountingDate: new Date('2026-01-17') }));
	check('Bizum never pairs', none({ ...ok, description: 'PAGO BIZUM DE LAURA GOMEZ' }));
}

console.log('\nSeveral candidates');
{
	// Same amount, same days: the partner's contribution must not win over your own transfer.
	// Sunday payment, booked by the sending bank on Monday.
	const legs = [
		leg(
			'out',
			'bankinter',
			'2026-06-01',
			-500,
			'TRANS INM/ Laura Gomez R (C',
			valued('2026-05-31')
		),
		leg('own', 'caixa', '2026-05-31', 500, 'TRANSFER INMEDIATA', { notes: 'LAURA GOMEZ RUIZ' }),
		leg('partner', 'caixa', '2026-06-01', 500, 'MARC VIDAL TORRES', { notes: 'Fondo común' })
	];
	check('own name beats the closer date', eq(run(legs).links, ['out>own']));
}
{
	const legs = [
		leg(
			'toCaixa',
			'bankinter',
			'2026-08-31',
			-500,
			'TRANS INM/ Laura Gomez R (C',
			valued('2026-08-29')
		),
		leg(
			'toRev',
			'bankinter',
			'2026-08-31',
			-500,
			'TRANS INM/ Laura Gomez Ruiz',
			valued('2026-08-29')
		),
		leg('caixa', 'caixa', '2026-08-29', 500, 'TRANSFER INMEDIATA', { notes: 'LAURA GOMEZ RUIZ' }),
		leg('rev', 'revolut', '2026-08-29', 500, 'Pago de LAURA GOMEZ RUIZ')
	];
	const past = [
		{
			outAccountId: 'bankinter',
			outDescription: 'TRANS INM/ Laura Gomez Ruiz',
			inAccountId: 'revolut',
			inDescription: 'Pago de LAURA GOMEZ RUIZ'
		}
	];
	const expected = ['toCaixa>caixa', 'toRev>rev'];
	check(
		'cut-off bank name and past links untangle two',
		eq(run(legs, undefined, past).links, expected)
	);
	check(
		'same result whatever the row order',
		[
			[3, 2, 1, 0],
			[1, 3, 0, 2],
			[2, 0, 3, 1]
		].every((order) =>
			eq(
				run(
					order.map((i) => legs[i]),
					undefined,
					past
				).links,
				expected
			)
		)
	);
}
{
	const legs = [
		leg('out', 'bankinter', '2026-03-02', -500, 'TRANS INM/ Laura Gomez'),
		leg('a', 'caixa', '2026-03-02', 500, 'TRANSFER', { notes: 'LAURA GOMEZ' }),
		leg('b', 'revolut', '2026-03-02', 500, 'Pago de LAURA GOMEZ')
	];
	const r = run(legs);
	check('a real tie is not linked', r.links.length === 0);
	check(
		'both options are offered, once',
		r.suggestions.get('out')?.length === 2 && r.suggestions.size === 1
	);
}

{
	// Two identical payments, one from an account Clair doesn't know: the IBAN tells which.
	const legs = [
		leg('out', 'bankinter', '2026-09-24', -1000, 'TRANS INM/ Laura Gomez', { ibanLast4: '1111' }),
		leg('mine', 'broker', '2026-09-24', 1000, 'Transfer from LAURA GOMEZ (··1111)', {
			counterpartyIbanLast4: '1111'
		}),
		leg('unknown', 'broker', '2026-09-24', 1000, 'Transfer from LAURA GOMEZ (··2222)', {
			counterpartyIbanLast4: '2222'
		})
	];
	check('matching IBAN digits settle a tie', eq(run(legs).links, ['out>mine']));
	const saved = legs.map((l) => ({ ...l, ibanLast4: '9999' }));
	check(
		'wrong digits on the account only lose the hint',
		run(saved).suggestions.get('out')?.length === 2
	);
}

console.log('\nBooking date and value date');
{
	// Sent on Thursday night, booked on Friday by the sending bank.
	const legs = [
		leg('out', 'bankinter', '2026-09-25', -500, 'TRANS INM/ Laura Gomez', valued('2026-09-24')),
		leg('in', 'revolut', '2026-09-24', 500, 'Pago de LAURA GOMEZ', {
			accountingDate: new Date('2026-09-24T21:14:23Z'),
			...valued('2026-09-26') // settled later: says nothing about when it arrived
		})
	];
	const [pair] = matchTransfers(legs, new Set(['out'])).links;
	check('late-night payment counts as the same day', pair?.daysDiff === 0);
	check('a later value date is ignored', day(movementDate(legs[1])) === '24 Sep 2026');
	check(
		'no value date: the booking date',
		day(movementDate({ ...legs[0], valueDate: null })) === '25 Sep 2026'
	);
	check(
		'dates sent as JSON work too',
		day(movementDate(JSON.parse(JSON.stringify(legs[0])))) === '24 Sep 2026'
	);
	check('near midnight the day does not shift', day('2026-09-24T23:50:00.000Z') === '24 Sep 2026');
}

console.log('\nIdentical twins');
{
	const legs = [
		leg('o1', 'bankinter', '2026-08-31', -900, 'TRANS INM/ LAURA GOMEZ'),
		leg('o2', 'bankinter', '2026-08-31', -900, 'TRANS INM/ LAURA GOMEZ'),
		leg('i1', 'broker', '2026-08-29', 900, 'De LAURA GOMEZ', plain),
		leg('i2', 'broker', '2026-08-31', 900, 'De LAURA GOMEZ', plain)
	];
	const links = run(legs).links;
	check(
		'both pairs link, each row used once',
		links.length === 2 && new Set(links.flatMap((l) => l.split('>'))).size === 4
	);
	check('one copy missing: the other still links', run(legs.slice(0, 3)).links.length === 1);
}

console.log('\nCash withdrawals');
{
	const legs = [
		leg('atm', 'bankinter', '2026-02-10', -50, 'RETIRADA DE EFECTIVO 1234'),
		leg('wallet', 'wallet', '2026-02-10', 50, 'Pocket money', plain)
	];
	check('ATM withdrawal links to a cash deposit', eq(run(legs, ['wallet']).links, ['atm>wallet']));
}

console.log('\nManual dialog order');
{
	const source = leg('out', 'bankinter', '2026-06-01', -500, 'TRANS INM/ Laura Gomez R (C');
	const own = leg('own', 'caixa', '2026-05-31', 500, 'TRANSFER', { notes: 'LAURA GOMEZ' });
	const other = leg('other', 'revolut', '2026-06-01', 500, 'Sold my bike', plain);
	const scores = scoreCandidates(source, [other, own], []);
	check('the likelier candidate scores higher', scores.get('own')! > scores.get('other')!);
}

console.log('');
if (failures > 0) {
	console.log(` ${failures} assertion(s) FAILED ✗`);
	process.exit(1);
}
console.log(' All assertions passed ✓\n');

#!/usr/bin/env tsx
/**
 * Transaction links — pure unit tests (no DB): netting and validation ($lib/links.ts).
 *
 * Run: TSX_TSCONFIG_PATH=tests/_shims/tsconfig.tsx.json npx tsx tests/transaction_links/run.ts
 */
import { allocationEur, netEur, planLink, type LinkPlan } from '../../src/lib/links.js';

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
	if (!ok) failures++;
	console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
}
const close = (a: number, b: number) => Math.abs(a - b) < 1e-9;
const eur = (amount: number) => ({ amount, eur: amount });

console.log('\n── netting ────────────────────────────────────────────────────');
// I paid 60 for three; two friends sent 20 each.
const dinner = eur(-60);
const bizumA = eur(20);
const bizumB = eur(20);
check(
	'60 paid, 2 × 20 back → my cost is 20',
	close(
		netEur(
			dinner,
			[
				{ from: bizumA, amount: null },
				{ from: bizumB, amount: null }
			],
			[]
		),
		-20
	)
);
check('each fully linked Bizum counts 0', close(netEur(bizumA, [], [{ amount: null }]), 0));

// One 300 transfer covers a dinner (200) and two taxis (50 + 50).
const transfer = eur(300);
check('dinner gets 200', close(netEur(eur(-200), [{ from: transfer, amount: 200 }], []), 0));
check('taxi gets 50', close(netEur(eur(-50), [{ from: transfer, amount: 50 }], []), 0));
check(
	'the transfer is fully allocated',
	close(netEur(transfer, [], [{ amount: 200 }, { amount: 50 }, { amount: 50 }]), 0)
);

// Partial: 100 in, only 60 linked → 40 still counts as an inflow.
check('unallocated remainder still counts', close(netEur(eur(100), [], [{ amount: 60 }]), 40));

// Cross-currency: 1000 SEK in, worth 90 EUR; 500 SEK linked → 45 EUR.
const sek = { amount: 1000, eur: 90 };
check('SEK allocation valued at its own rate', close(allocationEur(sek, 500), 45));
check(
	'EUR expense net of a SEK refund',
	close(netEur(eur(-100), [{ from: sek, amount: 500 }], []), -55)
);

console.log('\n── validation ─────────────────────────────────────────────────');
type Args = Parameters<typeof planLink>[0];
const plan = (a: Omit<Args, 'toleranceEur'> & { toleranceEur?: number }): LinkPlan =>
	planLink({ toleranceEur: 1, ...a });
const ok = (a: Parameters<typeof plan>[0]) => !('error' in plan(a));
check(
	'simple full link',
	ok({ from: eur(20), to: eur(-60), amount: null, fromGiven: [], toReceivedEur: 0 })
);
check(
	'a full link stores null (all of it)',
	JSON.stringify(
		plan({ from: eur(20), to: eur(-60), amount: null, fromGiven: [], toReceivedEur: 0 })
	) === JSON.stringify({ amount: null, leftoverEur: 0 })
);
check(
	'from must be an inflow',
	!ok({ from: eur(-20), to: eur(-60), amount: null, fromGiven: [], toReceivedEur: 0 })
);
check(
	'to must be an outflow',
	!ok({ from: eur(20), to: eur(60), amount: null, fromGiven: [], toReceivedEur: 0 })
);
check(
	'amount above the inflow refused',
	!ok({ from: eur(20), to: eur(-60), amount: 25, fromGiven: [], toReceivedEur: 0 })
);
check(
	'second link on a fully linked inflow refused',
	!ok({ from: eur(20), to: eur(-60), amount: 5, fromGiven: [null], toReceivedEur: 0 })
);
check(
	'split one inflow over two expenses',
	ok({ from: eur(300), to: eur(-50), amount: 50, fromGiven: [200], toReceivedEur: 0 })
);
check(
	'over-allocating an inflow refused',
	!ok({ from: eur(300), to: eur(-200), amount: 150, fromGiven: [200], toReceivedEur: 0 })
);
check(
	'paying back exactly the cost is fine',
	ok({ from: eur(40), to: eur(-60), amount: null, fromGiven: [], toReceivedEur: 20 })
);
check(
	'three friends × 50 on 200: the third still fits',
	ok({ from: eur(50), to: eur(-200), amount: null, fromGiven: [], toReceivedEur: 100 })
);

console.log('\n── payback tolerance ──────────────────────────────────────────');
const wellhub = plan({
	from: eur(67),
	to: eur(-66.99),
	amount: null,
	fromGiven: [],
	toReceivedEur: 0
});
check(
	'67 for a 66.99 expense: capped at 66.99, 0.01 left on the payback',
	JSON.stringify(wellhub) === JSON.stringify({ amount: 66.99, leftoverEur: 0.01 }),
	JSON.stringify(wellhub)
);
check(
	'capped expense nets to exactly 0',
	'amount' in wellhub &&
		close(netEur(eur(-66.99), [{ from: eur(67), amount: wellhub.amount }], []), 0)
);
check(
	'the payback keeps the cent',
	'amount' in wellhub && close(netEur(eur(67), [], [{ amount: wellhub.amount }]), 0.01)
);
check(
	'a typed amount slightly above the cost is capped too',
	JSON.stringify(
		plan({ from: eur(67), to: eur(-66.99), amount: 67, fromGiven: [], toReceivedEur: 0 })
	) === JSON.stringify({ amount: 66.99, leftoverEur: 0.01 })
);
check(
	'beyond the tolerance is refused',
	!ok({ from: eur(80), to: eur(-66.99), amount: null, fromGiven: [], toReceivedEur: 0 })
);
check(
	'a wider workspace tolerance accepts it',
	ok({
		from: eur(80),
		to: eur(-66.99),
		amount: null,
		fromGiven: [],
		toReceivedEur: 0,
		toleranceEur: 20
	})
);
check(
	'tolerance 0 refuses even one cent',
	!ok({
		from: eur(67),
		to: eur(-66.99),
		amount: null,
		fromGiven: [],
		toReceivedEur: 0,
		toleranceEur: 0
	})
);
check(
	'an expense already paid back in full refuses more',
	!ok({ from: eur(5), to: eur(-60), amount: null, fromGiven: [], toReceivedEur: 60 })
);
const sekCap = plan({
	from: { amount: 1000, eur: 90 },
	to: eur(-89.5),
	amount: null,
	fromGiven: [],
	toReceivedEur: 0
});
check(
	'cross-currency cap is stored in the payback currency',
	'amount' in sekCap && close(sekCap.amount ?? 0, 994.4444) && close(sekCap.leftoverEur, 0.5),
	JSON.stringify(sekCap)
);
const rest = plan({
	from: eur(300),
	to: eur(-120),
	amount: null,
	fromGiven: [200],
	toReceivedEur: 0
});
check(
	'empty amount on a partly used payment stores what is left, not null',
	JSON.stringify(rest) === JSON.stringify({ amount: 100, leftoverEur: 0 }),
	JSON.stringify(rest)
);

console.log(failures === 0 ? '\n✓ all passed' : `\n✗ ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);

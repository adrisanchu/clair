#!/usr/bin/env tsx
/**
 * Transaction links — pure unit tests (no DB): netting and validation ($lib/links.ts).
 *
 * Run: TSX_TSCONFIG_PATH=tests/_shims/tsconfig.tsx.json npx tsx tests/transaction_links/run.ts
 */
import { allocationEur, netEur, validateNewLink } from '../../src/lib/links.js';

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
const ok = (a: Parameters<typeof validateNewLink>[0]) => validateNewLink(a) === null;
check(
	'simple full link',
	ok({ from: eur(20), to: eur(-60), amount: null, fromGiven: [], toReceivedEur: 0 })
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
	'paying back more than the cost refused',
	!ok({ from: eur(50), to: eur(-60), amount: null, fromGiven: [], toReceivedEur: 20 })
);
check(
	'paying back exactly the cost is fine',
	ok({ from: eur(40), to: eur(-60), amount: null, fromGiven: [], toReceivedEur: 20 })
);

console.log(failures === 0 ? '\n✓ all passed' : `\n✗ ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);

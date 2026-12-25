#!/usr/bin/env tsx
/**
 * Joint accounts — pure unit tests (no DB): effectiveShare and validateShares ($lib/shares.ts).
 *
 * Run: TSX_TSCONFIG_PATH=tests/_shims/tsconfig.tsx.json npx tsx tests/joint_accounts/run.ts
 */
import { effectiveShare, validateShares } from '../../src/lib/shares.js';

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
	if (!ok) failures++;
	console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
}
const close = (a: number, b: number) => Math.abs(a - b) < 1e-9;

console.log('\n── effectiveShare ─────────────────────────────────────────────');
const equal = [
	{ userId: 'me', share: null },
	{ userId: 'partner', share: null }
];
check('equal split of 2 → 1/2', close(effectiveShare('me', [], equal, 'me'), 0.5));
check(
	'equal split of 3 → 1/3',
	close(effectiveShare('me', [], [...equal, { userId: 'x', share: null }], 'me'), 1 / 3)
);
const custom = [
	{ userId: 'me', share: 0.7 },
	{ userId: 'partner', share: 0.3 }
];
check('custom 70/30 → 0.7 for me', close(effectiveShare('me', [], custom, 'me'), 0.7));
check('custom 70/30 → 0.3 for partner', close(effectiveShare('partner', [], custom, 'me'), 0.3));
check('non-member of a joint account → 0', effectiveShare('guest', [], equal, 'me') === 0);
check('no members: owner → 1', effectiveShare('me', [], [], 'me') === 1);
check('no members: anyone else → 0', effectiveShare('partner', [], [], 'me') === 0);
const onlyMine = [{ userId: 'me', share: 1 }];
check('tx override wins over the account split', effectiveShare('me', onlyMine, equal, 'me') === 1);
check(
	'member without a row in the tx override → 0',
	effectiveShare('partner', onlyMine, equal, 'me') === 0
);
check(
	'shares of every member add up to 1',
	close(
		['me', 'partner'].reduce((t, u) => t + effectiveShare(u, [], custom, 'me'), 0),
		1
	)
);

console.log('\n── validateShares ─────────────────────────────────────────────');
check('equal split is valid for an account', validateShares(equal, { allowEqual: true }) === null);
check(
	'equal split is refused for a transaction',
	validateShares(equal, { allowEqual: false }) !== null
);
check('70/30 is valid', validateShares(custom, { allowEqual: true }) === null);
check(
	'thirds rounded to 4 decimals are valid',
	validateShares(
		[
			{ userId: 'a', share: 0.3333 },
			{ userId: 'b', share: 0.3333 },
			{ userId: 'c', share: 0.3334 }
		],
		{ allowEqual: false }
	) === null
);
check(
	'60/30 refused',
	validateShares(
		[
			{ userId: 'a', share: 0.6 },
			{ userId: 'b', share: 0.3 }
		],
		{ allowEqual: true }
	) !== null
);
check(
	'mixed set/unset refused',
	validateShares(
		[
			{ userId: 'a', share: 1 },
			{ userId: 'b', share: null }
		],
		{ allowEqual: true }
	) !== null
);
check(
	'duplicate member refused',
	validateShares(
		[
			{ userId: 'a', share: 0.5 },
			{ userId: 'a', share: 0.5 }
		],
		{ allowEqual: true }
	) !== null
);
check('empty refused', validateShares([], { allowEqual: true }) !== null);
check(
	'negative refused',
	validateShares(
		[
			{ userId: 'a', share: 1.5 },
			{ userId: 'b', share: -0.5 }
		],
		{ allowEqual: true }
	) !== null
);

console.log(failures === 0 ? '\n✓ all passed' : `\n✗ ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);

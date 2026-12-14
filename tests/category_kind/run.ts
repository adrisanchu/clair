#!/usr/bin/env tsx
/**
 * Category kind — pure unit tests (no DB).
 *
 * A category's kind (expense / income / investment) decides how its rows count in reports.
 * Covers:
 *  - effectiveKind: own kind, inherited from the parent (subcategory null), override,
 *    missing parent / unknown label → expense;
 *  - kindAfterMove: re-nesting never changes a category's effective kind.
 *
 * Run: npx tsx tests/category_kind/run.ts
 */
import {
	effectiveKind,
	kindAfterMove,
	isCategoryKind,
	type CategoryKind
} from '../../src/lib/constants/categories.js';

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
	if (!ok) failures++;
	console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
}
const k = (kind: CategoryKind | null) => ({ kind });

console.log('\n── effectiveKind ─────────────────────────────────────────────');
check('top-level own kind', effectiveKind(k('income')) === 'income');
check('subcategory null inherits parent', effectiveKind(k(null), k('investment')) === 'investment');
check('subcategory override beats parent', effectiveKind(k('income'), k('investment')) === 'income');
check('null with no parent → expense', effectiveKind(k(null), null) === 'expense');
check('unknown label (no row) → expense', effectiveKind(null) === 'expense');
check('undefined row → expense', effectiveKind(undefined, undefined) === 'expense');

console.log('\n── kindAfterMove ─────────────────────────────────────────────');
// Promote to top level: store the effective kind explicitly.
check('inheriting child promoted keeps parent kind', kindAfterMove(null, k('investment'), null) === 'investment');
check('overriding child promoted keeps own kind', kindAfterMove('income', k('investment'), null) === 'income');
// Nest under a parent: inherit when it matches, else keep as an override.
check('top-level nested under same-kind parent → inherit (null)', kindAfterMove('expense', null, k('expense')) === null);
check('top-level nested under other-kind parent → keeps override', kindAfterMove('expense', null, k('investment')) === 'expense');
check('inheriting child moved between same-kind parents stays null', kindAfterMove(null, k('investment'), k('investment')) === null);
check('inheriting child moved to other-kind parent keeps old kind', kindAfterMove(null, k('income'), k('expense')) === 'income');

console.log('\n── isCategoryKind ────────────────────────────────────────────');
check('accepts the three kinds', ['expense', 'income', 'investment'].every(isCategoryKind));
check('rejects anything else', ![null, undefined, 'transfer', 'Income', 3].some(isCategoryKind));

console.log('\n──────────────────────────────────────────────────────────────');
if (failures > 0) {
	console.log(` ${failures} assertion(s) FAILED ✗`);
	process.exit(1);
}
console.log(' All assertions passed ✓\n');

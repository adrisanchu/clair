#!/usr/bin/env tsx
/**
 * preCategorize — pure unit tests (no DB), issue #91.
 *
 * Income wording (payslip, tax refund, pension, benefit) on an inflow is never a transfer
 * candidate, even when the bank's type column flagged it. Everything else keeps the old rules:
 * "TRANS…" / "TRASPASO" become candidates, outflows with income words are untouched.
 *
 * Run: TSX_TSCONFIG_PATH=tests/_shims/tsconfig.tsx.json npx tsx tests/pre_categorize/run.ts
 */
import { preCategorize, looksLikeIncome } from '../../src/lib/server/parsers/pre-categorize.js';
import type { NormalizedTransaction } from '../../src/lib/server/parsers/types.js';

let failures = 0;
function check(label: string, ok: boolean) {
	if (!ok) failures++;
	console.log(`  ${ok ? '✓' : '✗'} ${label}`);
}

const row = (description: string, amount: number, isTransferCandidate = false) =>
	({ description, amount, isTransferCandidate }) as NormalizedTransaction;
const flagged = (description: string, amount: number, typeFlag = false) =>
	preCategorize(row(description, amount, typeFlag)).isTransferCandidate;

console.log('\n── income wins over the transfer patterns ─────────────────────');
check(
	'payslip "TRANSF NOMIN /EMPLOYER" is not a transfer',
	!flagged('TRANSF NOMIN /ACME SA', 2500)
);
check('"TRANSFERENCIA NOMINA" is not a transfer', !flagged('TRANSFERENCIA NOMINA ACME', 2500));
check('tax refund is not a transfer', !flagged('TRANS /DEVOLUCIONES TRIBUTARIA', 900));
check('"DEVOLUCION RENTA" is not a transfer', !flagged('TRANSF DEVOLUCION RENTA 2025', 400));
check('pension inflow is not a transfer', !flagged('TRANSFERENCIA PENSION INSS', 1100));
check('benefit inflow is not a transfer', !flagged('TRANSF PRESTACION DESEMPLEO', 800));
check('type-column flag is cleared for a payslip', !flagged('ABONO NOMINA', 2500, true));
check(
	'looksLikeIncome: payslip inflow',
	looksLikeIncome({ description: 'NÓMINA ENERO', amount: 10 })
);

console.log('\n── everything else unchanged ──────────────────────────────────');
check('plain "TRANSF" inflow is still a candidate', flagged('TRANSF /JANE DOE', 500));
check('"TRASPASO" is still a candidate', flagged('TRASPASO PROPIO', 500));
check('"TRANS INM/" outflow is still a candidate', flagged('TRANS INM/ JANE DOE', -500));
check(
	'pension-plan contribution (outflow) keeps the transfer rule',
	flagged('TRANSF APORT. PLAN PENSION', -70)
);
check(
	'income word on an outflow is not income',
	!looksLikeIncome({ description: 'NOMINA', amount: -10 })
);
check('"NOMINAL" is not a payslip', flagged('TRANSF VALOR NOMINAL', 100));
check('type-column flag kept on a non-income row', flagged('CARD PAYMENT', -5, true));
check('unrelated row stays unflagged', !flagged('MERCADONA', -40));

console.log(failures === 0 ? '\n✓ all passed' : `\n✗ ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);

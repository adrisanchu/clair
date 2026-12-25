/**
 * Description wording that marks an inflow as income, never as a transfer between the user's own
 * accounts: payslips, tax refunds, pensions and public benefits. Checked before the transfer
 * patterns in `preCategorize`, because Spanish banks word a payslip as a transfer
 * ("TRANSF NOMIN /<EMPLOYER>") and a tax refund too ("TRANS /DEVOLUCIONES TRIBUTARIA").
 *
 * Only applied to inflows: "APORT. PLAN PENSIONES" is an outflow into a pension plan.
 * Case- and accent-insensitive at the call site via `i` + the explicit accented letters.
 */
export const INCOME_DESCRIPTION_PATTERN =
	/\bn[oó]mina?\b|\bpayroll\b|\bsalary\b|\bsalario\b|devoluci[oó]n(es)? (tributaria|de la renta|renta|irpf|hacienda)|\bpensi[oó]n\b|\bprestaci[oó]n\b/i;

import { error, json } from '@sveltejs/kit';
import { and, eq, isNull } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '$lib/server/db/index.js';
import { bankAccounts } from '$lib/server/db/schema.js';
import { getFullAccessAccountIds } from '$lib/server/db/access.js';
import { anchorBalance, setOpeningBalance } from '$lib/server/balance.js';

// ─── PATCH /api/accounts/[id]/balance ─────────────────────────────────────────
// Manually set a balance. Two modes:
//   { mode: 'current', amount, asOf? }  the balance is `amount` (as of `asOf`, yyyy-MM-dd, or
//                                       now when omitted). The opening row is derived from it.
//   { mode: 'opening', amount }         the opening balance is `amount`; later rows apply on top.
// Either way the derived totals (current_balance, FX valuation) are refreshed in the same request.

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export const PATCH: RequestHandler = async ({ params, request, locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');

	const accessibleIds = await getFullAccessAccountIds(locals.user.id);
	if (!accessibleIds.includes(params.id)) throw error(403, 'Access denied to this account');

	const account = await db.query.bankAccounts.findFirst({
		where: and(eq(bankAccounts.id, params.id), isNull(bankAccounts.deletedAt)),
		columns: { id: true }
	});
	if (!account) throw error(404, 'Account not found');

	const body = await request.json().catch(() => null);
	const amount: unknown = body?.amount;
	if (typeof amount !== 'number' || !Number.isFinite(amount)) {
		throw error(400, 'amount must be a finite number');
	}
	const rounded = Math.round(amount * 10000) / 10000;

	if (body.mode === 'current') {
		const asOf = body.asOf ?? null;
		if (asOf !== null && (typeof asOf !== 'string' || !ISO_DATE.test(asOf))) {
			throw error(400, 'asOf must be yyyy-MM-dd');
		}
		await anchorBalance(account.id, rounded, asOf, locals.user.id);
	} else if (body.mode === 'opening') {
		await setOpeningBalance(account.id, rounded, locals.user.id);
	} else {
		throw error(400, "mode must be 'current' or 'opening'");
	}

	return json({ ok: true });
};

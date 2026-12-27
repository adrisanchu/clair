import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	describeError,
	listAspsps,
	requireCredentials
} from '$lib/server/bank-sync/connections.js';

// ─── GET /api/bank-sync/aspsps?country=ES ────────────────────────────────────
// The banks Enable Banking can connect in a country, read with the user's own app.

export const GET: RequestHandler = async ({ url, locals }) => {
	if (!locals.user) throw error(401, 'Unauthorized');
	const country = (url.searchParams.get('country') ?? 'ES').toUpperCase();
	if (!/^[A-Z]{2}$/.test(country)) throw error(400, 'country is a 2-letter code');
	try {
		const creds = await requireCredentials(locals.user.id);
		const aspsps = await listAspsps(creds, country);
		return json({
			aspsps: aspsps.map((a) => ({ name: a.name, country: a.country, logo: a.logo ?? null }))
		});
	} catch (e) {
		throw error(502, describeError(e));
	}
};

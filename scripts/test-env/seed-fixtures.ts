/**
 * Seeds the TEST environment with accounts + bank files from tests/, going through the
 * REAL HTTP upload pipeline (POST /api/accounts → POST /api/accounts/:id/import) — so
 * dedup, balances, FX detection, transfer linking and AI tagging all run exactly as
 * they do for a user. Called by scripts/test-env/reset.sh against a throwaway dev
 * server; not meant to be run against preview/prod (it refuses non-localhost URLs).
 *
 *   npx tsx scripts/test-env/seed-fixtures.ts --base-url=http://localhost:5199
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';

type AccountSpec =
	| {
			displayName: string;
			accountType: 'bank';
			bankProfileId: string;
			currency: string;
			ibanLast4: string;
			files: string[];
	  }
	| { displayName: string; accountType: 'cash'; currency: string; files: [] };

// Mirrors the hand-built test workspace: overlapping Revolut exports exercise dedup,
// Bankinter ↔ Revolut transfers, SEK/VND/JPY exercise FX + fees. Files are imported in
// order. Deliberately broken fixtures (tests/detector/) are left to their own harness.
// Fixture files are gitignored (`tests/**/data/` — real bank exports, never committed),
// so a missing file is skipped with a warning instead of failing the seed.
// Display names and ibanLast4 values are fake.
const ACCOUNTS: AccountSpec[] = [
	{
		displayName: 'Rev',
		accountType: 'bank',
		bankProfileId: 'revolut_eu',
		currency: 'EUR',
		ibanLast4: '9999',
		files: [
			'tests/backup/data/revolut-old-data.csv',
			'tests/data/revolut_eur_full-history.csv',
			'tests/data/revolut_eur_same-minute.csv',
			'tests/data/revolut_eur_dedup-second.csv',
			'tests/data/revolut_eur_mobile-mojibake.csv'
		]
	},
	{
		displayName: 'Bankinter',
		accountType: 'bank',
		bankProfileId: 'bankinter_es',
		currency: 'EUR',
		ibanLast4: '8888',
		files: ['tests/data/bankinter_eur_q1-2026.xlsx']
	},
	{
		displayName: 'Caixa',
		accountType: 'bank',
		bankProfileId: 'caixabank_es',
		currency: 'EUR',
		ibanLast4: '0000',
		files: ['tests/data/caixabank_eur_full-history.xls']
	},
	{
		displayName: 'Revolut (SEK)',
		accountType: 'bank',
		bankProfileId: 'revolut_eu',
		currency: 'SEK',
		ibanLast4: '2222',
		files: ['tests/data/revolut_sek_conversion.csv']
	},
	{
		displayName: 'Revolut (VND)',
		accountType: 'bank',
		bankProfileId: 'revolut_eu',
		currency: 'VND',
		ibanLast4: '3333',
		files: ['tests/data/revolut_vnd_clean.csv']
	},
	{
		displayName: 'Revolut (JPY)',
		accountType: 'bank',
		bankProfileId: 'revolut_eu',
		currency: 'JPY',
		ibanLast4: '4444',
		files: ['tests/data/revolut_jpy_fake-fees-and-states.csv']
	},
	{ displayName: 'Wallet', accountType: 'cash', currency: 'EUR', files: [] }
];

const TEST_USER = { email: 'test@test.com', password: 'test1234' };

const args = Object.fromEntries(
	process.argv
		.slice(2)
		.filter((a) => a.startsWith('--'))
		.map((a) => {
			const [key, ...rest] = a.slice(2).split('=');
			return [key, rest.join('=')];
		})
);
const baseUrl = args['base-url'];
if (!baseUrl) {
	console.error('Usage: npx tsx scripts/test-env/seed-fixtures.ts --base-url=http://localhost:5199');
	process.exit(1);
}
if (!['localhost', '127.0.0.1'].includes(new URL(baseUrl).hostname)) {
	console.error(`Refusing to seed a non-local server (${baseUrl}).`);
	process.exit(1);
}

// Better Auth checks Origin on state-changing requests.
const baseHeaders = { Origin: baseUrl };
let cookie = '';

async function api(path: string, init: RequestInit = {}): Promise<Response> {
	const res = await fetch(`${baseUrl}${path}`, {
		...init,
		headers: { ...baseHeaders, ...(cookie ? { Cookie: cookie } : {}), ...init.headers }
	});
	return res;
}

async function signIn() {
	const res = await api('/api/auth/sign-in/email', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(TEST_USER)
	});
	if (!res.ok) throw new Error(`sign-in failed: ${res.status} ${await res.text()}`);
	cookie = res.headers
		.getSetCookie()
		.map((c) => c.split(';')[0])
		.join('; ');
	if (!cookie) throw new Error('sign-in returned no session cookie');
}

async function createAccount(spec: AccountSpec): Promise<string> {
	const { files: _files, ...body } = spec;
	const res = await api('/api/accounts', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body)
	});
	if (!res.ok) throw new Error(`create "${spec.displayName}" failed: ${res.status} ${await res.text()}`);
	return ((await res.json()) as { id: string }).id;
}

async function importFile(accountId: string, file: string) {
	const form = new FormData();
	form.append('file', new Blob([readFileSync(file)]), basename(file));
	const res = await api(`/api/accounts/${accountId}/import`, { method: 'POST', body: form });
	const text = await res.text();
	if (!res.ok) return { ok: false as const, detail: `${res.status} ${text.slice(0, 160)}` };
	const r = JSON.parse(text) as Record<string, number>;
	return {
		ok: true as const,
		detail: `imported=${r.imported ?? 0} duplicates=${r.duplicates ?? 0} enriched=${r.enrichmentUpdates ?? 0} aiTagged=${r.aiTagged ?? 0}`
	};
}

await signIn();
console.log(`  signed in as ${TEST_USER.email}`);

let failures = 0;
for (const spec of ACCOUNTS) {
	const id = await createAccount(spec);
	console.log(`  ▸ ${spec.displayName} (${spec.accountType}, ${spec.currency})`);
	for (const file of spec.files) {
		if (!existsSync(file)) {
			console.log(`      – ${basename(file)} — missing locally (gitignored fixture), skipped`);
			continue;
		}
		const result = await importFile(id, file);
		if (!result.ok) failures++;
		console.log(`      ${result.ok ? '✓' : '✗'} ${basename(file)} — ${result.detail}`);
	}
}

if (failures > 0) {
	console.error(`\n  ${failures} fixture import(s) failed.`);
	process.exit(1);
}

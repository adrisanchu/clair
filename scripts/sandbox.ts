/**
 * Isolated sandboxes for the PREVIEW database (local Docker `clair_db`, real data).
 *
 * A sandbox is a throwaway owner user `<name>@sandbox.clair.local` with its OWN
 * workspace — it can't see or touch real accounts (all access is workspace-scoped).
 * Try things out logged in as the sandbox user, then destroy it: every row it owns is
 * deleted in one transaction, and the script verifies nothing outside it changed.
 *
 *   npm run sandbox -- create <name> [--password=...]   # prints the login
 *   npm run sandbox -- list
 *   npm run sandbox -- destroy <name>                   # dry run: shows what would go
 *   npm run sandbox -- destroy <name> --yes             # actually delete
 *
 * Targets DATABASE_URL from .env (preview) unless set in the shell. Local hosts only —
 * it refuses to run against Neon/prod.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import postgres from 'postgres';

try {
	(process as unknown as { loadEnvFile: (p: string) => void }).loadEnvFile('.env');
} catch {
	/* env may already be set */
}

const SANDBOX_DOMAIN = '@sandbox.clair.local';
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
	console.error('DATABASE_URL is not set — run from the project root with .env present.');
	process.exit(1);
}
const target = new URL(DATABASE_URL);
if (!['localhost', '127.0.0.1'].includes(target.hostname)) {
	console.error(`Refusing to run against a non-local database (${target.hostname}).`);
	process.exit(1);
}

const [command, name] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const flags = Object.fromEntries(
	process.argv
		.slice(2)
		.filter((a) => a.startsWith('--'))
		.map((a) => {
			const [key, ...rest] = a.slice(2).split('=');
			return [key, rest.join('=') || 'true'];
		})
);

function usage(): never {
	console.error(
		'Usage: npm run sandbox -- create <name> [--password=...] | list | destroy <name> [--yes]'
	);
	process.exit(1);
}

if (!command || !['create', 'list', 'destroy'].includes(command)) usage();
if (command !== 'list' && (!name || !NAME_RE.test(name))) {
	console.error('Sandbox name must be lowercase letters, digits or dashes (max 32 chars).');
	usage();
}

console.log(`Database: ${target.hostname}:${target.port || '5432'}${target.pathname}`);
const sql = postgres(DATABASE_URL, { onnotice: () => {} });

try {
	if (command === 'create') await create(name);
	else if (command === 'list') await list();
	else await destroy(name, flags['yes'] === 'true');
} finally {
	await sql.end();
}

// ─── create ──────────────────────────────────────────────────────────────────

async function create(name: string) {
	const email = `${name}${SANDBOX_DOMAIN}`;
	const [existing] = await sql`SELECT id FROM auth."user" WHERE email = ${email}`;
	if (existing) {
		console.error(`Sandbox "${name}" already exists — destroy it first or pick another name.`);
		process.exit(1);
	}
	const password = flags['password'] && flags['password'] !== 'true'
		? flags['password']
		: randomBytes(9).toString('base64url');

	// Reuse the real owner bootstrap (user + workspace + default categories).
	const res = spawnSync(
		'npx',
		['tsx', 'scripts/seed-owner.ts', `--email=${email}`, `--name=Sandbox ${name}`, `--password=${password}`],
		{ stdio: ['ignore', 'pipe', 'inherit'], env: process.env, encoding: 'utf8' }
	);
	if (res.status !== 0) {
		console.error('seed-owner failed.');
		process.exit(res.status ?? 1);
	}

	console.log(`\n✓ Sandbox "${name}" ready — its own workspace, no access to real accounts.`);
	console.log(`  Email:    ${email}`);
	console.log(`  Password: ${password}`);
	console.log(`  Remove with:  npm run sandbox -- destroy ${name} --yes`);
}

// ─── list ────────────────────────────────────────────────────────────────────

async function list() {
	const rows = await sql`
		SELECT u.email, u.created_at::timestamp(0) AS created,
		       (SELECT count(*) FROM core.workspace_members m WHERE m.user_id = u.id)::int AS workspaces,
		       (SELECT count(*) FROM core.bank_accounts b
		          JOIN core.workspace_members m ON m.workspace_id = b.workspace_id AND m.user_id = u.id)::int AS accounts,
		       (SELECT count(*) FROM core.transactions t
		          JOIN core.bank_accounts b ON b.id = t.bank_account_id
		          JOIN core.workspace_members m ON m.workspace_id = b.workspace_id AND m.user_id = u.id)::int AS transactions
		FROM auth."user" u
		WHERE u.email LIKE ${'%' + SANDBOX_DOMAIN}
		ORDER BY u.created_at`;
	if (rows.length === 0) console.log('No sandboxes.');
	else console.table(rows);
}

// ─── destroy ─────────────────────────────────────────────────────────────────

async function destroy(name: string, confirmed: boolean) {
	const email = `${name}${SANDBOX_DOMAIN}`;
	const [user] = await sql<{ id: string }[]>`SELECT id FROM auth."user" WHERE email = ${email}`;
	if (!user) {
		console.error(`No sandbox "${name}" (${email}).`);
		process.exit(1);
	}

	// Every workspace the sandbox belongs to, by membership (not by the one it has open).
	const memberships = await sql<{ workspace_id: string; role: string; outsiders: string[] | null }[]>`
		SELECT m.workspace_id, m.role,
		       (SELECT array_agg(u.email) FROM core.workspace_members o
		          JOIN auth."user" u ON u.id = o.user_id
		         WHERE o.workspace_id = m.workspace_id AND u.email NOT LIKE ${'%' + SANDBOX_DOMAIN}) AS outsiders
		FROM core.workspace_members m
		WHERE m.user_id = ${user.id}`;

	// Safety: never touch a workspace with a real member, so a real workspace can't be reached
	// through this path. Real people (who joined through an invite) must leave first.
	const shared = memberships.filter((m) => m.outsiders && m.outsiders.length > 0);
	if (shared.length > 0) {
		const who = [...new Set(shared.flatMap((m) => m.outsiders ?? []))].join(', ');
		console.error(`Refusing: the sandbox shares a workspace with non-sandbox members (${who}). They must leave it first.`);
		process.exit(1);
	}
	// Workspaces it owns are destroyed; in another sandbox's workspace it only loses its membership.
	const wsIds = memberships.filter((m) => m.role === 'owner').map((m) => m.workspace_id);
	const userIds = [user.id];

	const owned = await countOwned(wsIds, userIds);
	console.log(`Sandbox "${name}" owns ${wsIds.length} workspace(s):`);
	console.table(owned);

	if (!confirmed) {
		console.log(`Dry run — nothing deleted. Re-run with --yes to delete.`);
		return;
	}

	const before = await countOutside(wsIds, userIds);
	await sql.begin(async (tx) => {
		if (wsIds.length > 0) {
			await tx`DELETE FROM core.transaction_links WHERE workspace_id = ANY(${wsIds})`;
			await tx`DELETE FROM core.recurring_streams WHERE workspace_id = ANY(${wsIds})`;
			// Cascades: transactions, csv_uploads, account members, shares (by account).
			await tx`DELETE FROM core.bank_accounts WHERE workspace_id = ANY(${wsIds})`;
			await tx`DELETE FROM core.currency_conversions WHERE workspace_id = ANY(${wsIds})`;
			await tx`DELETE FROM core.categories WHERE workspace_id = ANY(${wsIds})`;
			await tx`DELETE FROM core.cost_groups WHERE workspace_id = ANY(${wsIds})`;
			await tx`DELETE FROM core.csv_column_mappings WHERE workspace_id = ANY(${wsIds})`;
			await tx`DELETE FROM core.invites WHERE workspace_id = ANY(${wsIds})`;
			// Cascades: workspace_members.
			await tx`DELETE FROM core.workspaces WHERE id = ANY(${wsIds})`;
		}
		await tx`DELETE FROM core.workspace_members WHERE user_id IN ${tx(userIds)}`;
		await tx`DELETE FROM core.invites WHERE invited_by_id IN ${tx(userIds)}`;
		await tx`DELETE FROM auth.session WHERE user_id IN ${tx(userIds)}`;
		await tx`DELETE FROM auth.account WHERE user_id IN ${tx(userIds)}`;
		await tx`DELETE FROM auth.verification WHERE identifier LIKE ${'%' + SANDBOX_DOMAIN + '%'}`;
		await tx`DELETE FROM auth."user" WHERE id IN ${tx(userIds)}`;

		// Abort (rollback) if anything outside the sandbox changed.
		const after = await countOutside(wsIds, userIds, tx);
		const changed = Object.keys(before).filter((k) => before[k] !== after[k]);
		if (changed.length > 0) throw new Error(`rows outside the sandbox changed: ${changed.join(', ')}`);
	});

	const left = await countOwned(wsIds, userIds);
	const leftover = Object.entries(left).filter(([, n]) => n > 0);
	if (leftover.length > 0) {
		console.error('Leftover rows:', Object.fromEntries(leftover));
		process.exit(1);
	}
	console.log(`✓ Sandbox "${name}" destroyed. Rows outside it untouched:`, before);
}

type Sql = typeof sql;

async function countOwned(wsIds: string[], userIds: string[], q: Sql = sql) {
	const [r] = await q<Record<string, number>[]>`
		SELECT
		  (SELECT count(*) FROM auth."user" WHERE id IN ${q(userIds)})::int AS users,
		  (SELECT count(*) FROM core.workspaces WHERE id = ANY(${wsIds}))::int AS workspaces,
		  (SELECT count(*) FROM core.workspace_members WHERE workspace_id = ANY(${wsIds}) OR user_id IN ${q(userIds)})::int AS memberships,
		  (SELECT count(*) FROM core.bank_accounts WHERE workspace_id = ANY(${wsIds}))::int AS bank_accounts,
		  (SELECT count(*) FROM core.transactions t JOIN core.bank_accounts b ON b.id = t.bank_account_id
		     WHERE b.workspace_id = ANY(${wsIds}))::int AS transactions,
		  (SELECT count(*) FROM core.categories WHERE workspace_id = ANY(${wsIds}))::int AS categories,
		  (SELECT count(*) FROM core.cost_groups WHERE workspace_id = ANY(${wsIds}))::int AS cost_groups,
		  (SELECT count(*) FROM core.currency_conversions WHERE workspace_id = ANY(${wsIds}))::int AS conversions,
		  (SELECT count(*) FROM core.invites WHERE workspace_id = ANY(${wsIds}) OR invited_by_id IN ${q(userIds)})::int AS invites,
		  (SELECT count(*) FROM auth.session WHERE user_id IN ${q(userIds)})::int AS sessions`;
	return r;
}

async function countOutside(wsIds: string[], userIds: string[], q: Sql = sql) {
	const [r] = await q<Record<string, number>[]>`
		SELECT
		  (SELECT count(*) FROM auth."user" WHERE id NOT IN ${q(userIds)})::int AS users,
		  (SELECT count(*) FROM core.workspaces WHERE NOT (id = ANY(${wsIds})))::int AS workspaces,
		  (SELECT count(*) FROM core.workspace_members
		     WHERE NOT (workspace_id = ANY(${wsIds})) AND user_id NOT IN ${q(userIds)})::int AS memberships,
		  (SELECT count(*) FROM core.bank_accounts WHERE NOT (workspace_id = ANY(${wsIds})))::int AS bank_accounts,
		  (SELECT count(*) FROM core.transactions t JOIN core.bank_accounts b ON b.id = t.bank_account_id
		     WHERE NOT (b.workspace_id = ANY(${wsIds})))::int AS transactions,
		  (SELECT count(*) FROM core.categories WHERE NOT (workspace_id = ANY(${wsIds})))::int AS categories`;
	return r;
}

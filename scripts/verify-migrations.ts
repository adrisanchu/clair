/**
 * Read-only check that a target database (e.g. prod Neon) has exactly the
 * migrations recorded in the local drizzle journal — nothing missing, nothing
 * extra, no edited-after-apply drift.
 *
 * It replicates Drizzle's own applied-migration bookkeeping: for each entry in
 * drizzle/migrations/meta/_journal.json it computes sha256(<tag>.sql raw bytes)
 * — the exact value drizzle-kit stores in drizzle.__drizzle_migrations.hash —
 * and diffs the ordered local hash list against the rows in the target DB.
 *
 * Usage:
 *   npm run db:verify:prod                                  # prod, via .env.prod
 *   DATABASE_URL="<any-db-url>" npx tsx scripts/verify-migrations.ts
 *
 * Exit code 0 = in line, 1 = drift (or connection error).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';

const MIGRATIONS_DIR = path.resolve('drizzle/migrations');

const url = process.env.DATABASE_URL;
if (!url) {
	console.error('DATABASE_URL is not set. Pass the target (prod) URL, e.g.\n' +
		'  DATABASE_URL="postgres://..." npx tsx scripts/verify-migrations.ts');
	process.exit(1);
}

type Local = { idx: number; tag: string; when: number; hash: string };

const journal = JSON.parse(
	fs.readFileSync(path.join(MIGRATIONS_DIR, 'meta/_journal.json'), 'utf8')
) as { entries: { idx: number; tag: string; when: number }[] };

const local: Local[] = journal.entries.map((e) => {
	const raw = fs.readFileSync(path.join(MIGRATIONS_DIR, `${e.tag}.sql`));
	return { idx: e.idx, tag: e.tag, when: e.when, hash: crypto.createHash('sha256').update(raw).digest('hex') };
});

// Name the target (host + db, never credentials) before connecting: local preview and prod can
// both be "in line", so this is the only way to see which database was actually checked.
const target = new URL(url);
console.log(`Target DB:      ${target.hostname}:${target.port || '5432'}${target.pathname}`);

const sql = postgres(url, { max: 1 });

try {
	const exists = await sql<{ exists: boolean }[]>`
		SELECT EXISTS (
			SELECT FROM information_schema.tables
			WHERE table_schema = 'drizzle' AND table_name = '__drizzle_migrations'
		) AS exists`;
	if (!exists[0].exists) {
		console.error('❌ drizzle.__drizzle_migrations does not exist on the target DB — no migrations have ever been applied there.');
		process.exit(1);
	}

	const applied = await sql<{ hash: string; created_at: string }[]>`
		SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at ASC`;

	const appliedHashes = new Set(applied.map((r) => r.hash));
	const localByHash = new Map(local.map((l) => [l.hash, l]));

	const missing = local.filter((l) => !appliedHashes.has(l.hash)); // in repo, not on prod → pending
	const extra = applied.filter((r) => !localByHash.has(r.hash)); // on prod, not in repo → unknown/drift

	console.log(`Local journal:  ${local.length} migrations (latest: ${local.at(-1)?.tag})`);
	console.log(`Target applied: ${applied.length} migrations`);
	console.log('');

	if (missing.length === 0 && extra.length === 0) {
		console.log('✅ In line — every local migration is applied on the target, and the target has no unknown migrations.');
		process.exit(0);
	}

	if (missing.length) {
		console.log(`⚠️  ${missing.length} migration(s) in repo NOT applied on target (would run on next db:migrate):`);
		for (const m of missing) console.log(`     - ${m.tag}`);
	}
	if (extra.length) {
		console.log(`⚠️  ${extra.length} migration(s) applied on target but NOT in repo (hash unknown — edited file or divergent history):`);
		for (const e of extra) console.log(`     - hash ${e.hash.slice(0, 12)}… (created_at ${e.created_at})`);
	}
	process.exit(1);
} finally {
	await sql.end();
}

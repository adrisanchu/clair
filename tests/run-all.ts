#!/usr/bin/env tsx
/**
 * Runs every test harness and reports one pass/fail verdict.
 *
 *   npm run test:all                    # rebuild the test DB (test:db:reset), then run everything
 *   npm run test:all -- --no-reset      # reuse the current test DB
 *   npm run test:all -- --filter=dedup  # only harnesses whose path contains "dedup"
 *
 * Discovery is automatic: `tests/<name>/run.ts`, `tests/<name>/db-test.ts`, plus `npm test`
 * (scripts/verify-import-safety.ts). A harness passes iff it exits 0, so harnesses must
 * `process.exit(1)` on failure. DB harnesses (those importing `_shims/load-test-env`) only ever
 * touch the test DB on localhost:5433; their output is shown only when they fail.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join } from 'node:path';

const args = process.argv.slice(2);
const noReset = args.includes('--no-reset');
const filter = args.find((a) => a.startsWith('--filter='))?.slice('--filter='.length);

const TESTS_DIR = 'tests';
const HARNESS_FILES = ['run.ts', 'db-test.ts'];

const harnesses = [
	...readdirSync(TESTS_DIR, { withFileTypes: true })
		.filter((d) => d.isDirectory() && !d.name.startsWith('_') && d.name !== 'data' && d.name !== 'backup')
		.flatMap((d) => HARNESS_FILES.map((f) => join(TESTS_DIR, d.name, f)))
		.filter((p) => existsSync(p)),
	'scripts/verify-import-safety.ts'
]
	.filter((p) => !filter || p.includes(filter))
	.sort();

if (harnesses.length === 0) {
	console.error(`No harness matches --filter=${filter}`);
	process.exit(1);
}

const needsDb = (p: string) => readFileSync(p, 'utf8').includes('_shims/load-test-env');

if (harnesses.some(needsDb)) {
	if (!noReset) {
		console.log('→ Rebuilding test DB (npm run test:db:reset)…');
		const reset = spawnSync('bash', ['scripts/test-env/reset.sh'], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
		if (reset.status !== 0) {
			console.error(reset.stdout.slice(-2000), reset.stderr.slice(-2000));
			console.error('✗ test:db:reset failed — not running harnesses.');
			process.exit(1);
		}
		console.log('  ✓ test DB ready\n');
	} else if (!(await reachable('localhost', 5433))) {
		console.error('✗ Test DB not reachable on localhost:5433 — run `npm run test:db:reset` (or drop --no-reset).');
		process.exit(1);
	}
}

// Children resolve env themselves (.env.test via load-test-env); never inherit a preview URL.
const env: NodeJS.ProcessEnv = { ...process.env, TSX_TSCONFIG_PATH: 'tests/_shims/tsconfig.tsx.json' };
delete env.DATABASE_URL;

const results: { path: string; ok: boolean; ms: number }[] = [];
for (const path of harnesses) {
	const start = Date.now();
	const run = spawnSync('npx', ['tsx', path], { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
	const ms = Date.now() - start;
	const ok = run.status === 0;
	results.push({ path, ok, ms });
	console.log(`${ok ? '✓' : '✗'} ${path.padEnd(40)} ${(ms / 1000).toFixed(1).padStart(5)}s${needsDb(path) ? '  [db]' : ''}`);
	if (!ok) {
		const out = `${run.stdout}${run.stderr}`.trim().split('\n').slice(-25).join('\n');
		console.log(out.replace(/^/gm, '    │ '));
	}
}

const failed = results.filter((r) => !r.ok);
const total = results.reduce((s, r) => s + r.ms, 0);
console.log(
	`\n${failed.length === 0 ? '✓' : '✗'} ${results.length - failed.length}/${results.length} passed in ${(total / 1000).toFixed(1)}s`
);
process.exit(failed.length === 0 ? 0 : 1);

function reachable(host: string, port: number): Promise<boolean> {
	return new Promise((resolve) => {
		const socket = createConnection({ host, port, timeout: 1500 });
		socket.once('connect', () => (socket.end(), resolve(true)));
		socket.once('error', () => resolve(false));
		socket.once('timeout', () => (socket.destroy(), resolve(false)));
	});
}

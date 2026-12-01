/**
 * Loads the TEST environment for DB-writing harnesses and refuses to run anywhere else.
 *
 * `.env` points at the PREVIEW database (local Docker `clair_db`, real data), so test
 * harnesses must never fall back to it. Load order mirrors Vite's `--mode test`:
 * `.env.test.local` first, then `.env.test` — `process.loadEnvFile` never overwrites a
 * variable that is already set, so shell vars win, then .local, then the committed file.
 *
 * Side-effect module: import it FIRST in a harness. ES modules evaluate in source order, so
 * the env is set before any later import (e.g. src/lib/server/db/index.ts) reads it.
 *
 *   import { TEST_DATABASE_URL as DATABASE_URL } from '../_shims/load-test-env.js';
 */
const TEST_DB_PORT = '5433';

export const TEST_DATABASE_URL = loadTestEnv();

function loadTestEnv(): string {
	const load = (process as unknown as { loadEnvFile: (p: string) => void }).loadEnvFile;
	for (const file of ['.env.test.local', '.env.test']) {
		try {
			load(file);
		} catch {
			/* optional file */
		}
	}

	const url = process.env.DATABASE_URL;
	if (!url) {
		console.error('DATABASE_URL not set — run from the project root (.env.test is committed).');
		process.exit(1);
	}

	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		console.error('DATABASE_URL is not a valid URL.');
		process.exit(1);
	}
	if (!['localhost', '127.0.0.1'].includes(parsed.hostname) || parsed.port !== TEST_DB_PORT) {
		console.error(
			`Refusing to run: DATABASE_URL points at ${parsed.hostname}:${parsed.port || '5432'}, ` +
				`not the test DB (localhost:${TEST_DB_PORT}). Test harnesses never touch preview/prod.`
		);
		process.exit(1);
	}
	return url;
}

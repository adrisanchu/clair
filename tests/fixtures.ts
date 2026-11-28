/**
 * Single entry point for test input files.
 *
 * All fixtures live flat in `tests/data/` (see tests/GLOSSARY.md for what each one holds).
 * They are real bank exports and gitignored (`tests/**\/data/`), so they're copied between
 * machines by hand — `fixturePath()` fails with a pointer to the glossary instead of a bare
 * ENOENT when one is missing.
 */
import { existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FIXTURES_DIR = join(dirname(fileURLToPath(import.meta.url)), 'data');

export function fixturePath(name: string): string {
	const path = join(FIXTURES_DIR, name);
	if (!existsSync(path)) {
		console.error(
			`Missing fixture ${relative(process.cwd(), path)} — test data is gitignored; copy ` +
				`tests/data/ from another machine (contents listed in tests/GLOSSARY.md).`
		);
		process.exit(1);
	}
	return path;
}

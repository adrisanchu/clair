#!/usr/bin/env tsx
/**
 * Checks the dark palette in src/routes/layout.css: every Clair colour token in `@theme` has a
 * dark value (or is deliberately shared), and the text/background pairs the app uses stay
 * readable (WCAG AA, 4.5:1) in dark mode.
 *
 * Run: npx tsx tests/theme_contrast/run.ts
 */
import { readFileSync } from 'node:fs';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
	if (!ok) failures++;
	console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? `  (${detail})` : ''}`);
}

const css = readFileSync('src/routes/layout.css', 'utf8');

/** Custom properties declared in the first `<selector> {` block. */
function block(selector: string): Map<string, string> {
	const start = css.indexOf(`\n${selector} {`);
	if (start < 0) throw new Error(`no "${selector}" block in layout.css`);
	const body = css.slice(start, css.indexOf('\n}', start));
	return new Map([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

const theme = block('@theme');
const dark = block('.dark');

// Same value in both modes: solid fills and dots that read on light and dark surfaces alike.
const SHARED = new Set([
	'color-primary-500',
	'color-primary-solid-hover',
	'color-success-500',
	'color-danger-400',
	'color-danger-500',
	'color-danger-solid',
	'color-danger-solid-hover',
	'color-warning-400',
	'color-warning-500',
	'color-border' // resolves to --border through `@theme inline`
]);

const missing = [...theme.keys()].filter(
	(t) => t.startsWith('color-') && !dark.has(t) && !SHARED.has(t)
);
check('every colour token has a dark value', missing.length === 0, missing.join(', '));

const luminance = (hex: string) => {
	const [r, g, b] = [1, 3, 5]
		.map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
		.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
function contrast(a: string, b: string) {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
}
const value = (token: string) => {
	const v = dark.get(token) ?? theme.get(token);
	if (!v || !/^#[0-9a-f]{6}$/i.test(v)) throw new Error(`${token}: expected a hex value, got ${v}`);
	return v;
};

const SURFACES = ['color-surface', 'color-surface-raised', 'color-surface-sunken', 'popover'];
const TEXT = [
	'color-text-primary',
	'color-text-secondary',
	'color-text-tertiary',
	'color-primary-600',
	'color-success-600',
	'color-danger-600',
	'color-warning-600'
];
const PAIRS: [text: string, background: string][] = [
	...TEXT.flatMap((t) => SURFACES.map((s): [string, string] => [t, s])),
	['color-text-primary', 'color-surface-selected'],
	['color-primary-600', 'color-primary-50'],
	['color-primary-700', 'color-primary-100'],
	['color-success-600', 'color-success-50'],
	['color-success-700', 'color-success-100'],
	['color-danger-600', 'color-danger-50'],
	['color-warning-700', 'color-warning-50'],
	['color-warning-700', 'color-warning-100'],
	['color-text-secondary', 'color-primary-50'],
	['color-text-secondary', 'color-warning-50']
];
for (const [text, background] of PAIRS) {
	const ratio = contrast(value(text), value(background));
	check(`${text} on ${background}`, ratio >= 4.5, ratio.toFixed(2));
}

console.log(failures ? `\n✗ ${failures} failed` : '\n✓ all passed');
process.exit(failures ? 1 : 0);

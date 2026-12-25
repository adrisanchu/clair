#!/usr/bin/env tsx
/**
 * Replays every past import through the transfer matcher and compares the outcome with the links
 * stored in the database, so a change to the rules can be judged on real data.
 *
 * READ-ONLY: the session is opened with default_transaction_read_only, so it can run on preview.
 * Imports are replayed in upload order from a blank slate (no links). A row being imported carries
 * only the flag its parser gives it; the AI's flag counts from the next import on, as in the app.
 *
 *   npm run backtest:transfers                         # replay (DATABASE_URL, else .env = preview)
 *   npm run backtest:transfers -- --file=export.csv    # also: what would this file link today?
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import postgres from 'postgres';
import type { MatchLeg, PastLink, ScoredPair } from '../src/lib/server/transfer-matcher.js';

const { matchTransfers } = await import('../src/lib/server/transfer-matcher.js');
const { preCategorize } = await import('../src/lib/server/parsers/pre-categorize.js');
const { uploadAndParse, getProfile } = await import('../src/lib/server/parsers/index.js');
const { ATM_WITHDRAWAL_PATTERN } = await import('../src/lib/constants/transfers.js');

if (!process.env.DATABASE_URL) process.loadEnvFile('.env');
const sql = postgres(process.env.DATABASE_URL!, {
	max: 1,
	connection: { default_transaction_read_only: true }
});

interface Row extends MatchLeg {
	counterpartId: string | null;
	profile: string | null;
	batch: string;
}

const rows: Row[] = (
	await sql`
		SELECT t.id, t.bank_account_id, b.display_name, b.institution_name, b.account_type,
		       b.bank_profile_id, b.iban_last4, t.accounting_date AT TIME ZONE 'UTC' AS accounting_date,
		       t.value_date AT TIME ZONE 'UTC' AS value_date,
		       t.amount, t.currency, t.description, t.notes, t.is_transfer,
		       t.transfer_counterpart_id,
		       to_jsonb(t)->>'counterparty_iban_last4' AS counterparty_iban_last4, COALESCE(u.uploaded_at, t.created_at)::text AS batch
		FROM core.transactions t
		JOIN core.bank_accounts b ON b.id = t.bank_account_id
		LEFT JOIN core.csv_uploads u ON u.id = t.csv_upload_id
		WHERE t.status = 'posted' AND NOT t.is_opening_balance
		  AND t.conversion_counterpart_id IS NULL AND b.deleted_at IS NULL`
).map((r) => ({
	id: r.id,
	bankAccountId: r.bank_account_id,
	accountName: r.display_name,
	institutionName: r.institution_name,
	accountType: r.account_type,
	ibanLast4: r.iban_last4,
	accountingDate: r.accounting_date,
	valueDate: r.value_date,
	amount: parseFloat(r.amount),
	currency: r.currency,
	description: r.description,
	notes: r.notes,
	// Absent until migration 0021 has run on the target database.
	counterpartyIbanLast4: r.counterparty_iban_last4 ?? null,
	isTransfer: r.is_transfer,
	counterpartId: r.transfer_counterpart_id,
	profile: r.bank_profile_id,
	batch: r.batch
}));
await sql.end();

// The bank's own type isn't stored, so for Revolut its transfer rows are told by their wording.
const REVOLUT_TRANSFER = /^(pago de|transferencia (de|a)|to |una recarga)/i;

function parserFlag(r: Row): boolean {
	if (r.profile === 'revolut_eu') return REVOLUT_TRANSFER.test(r.description);
	if (ATM_WITHDRAWAL_PATTERN.test(r.description)) return true;
	return preCategorize({
		description: r.description,
		amount: r.amount,
		isTransferCandidate: false
	} as Parameters<typeof preCategorize>[0]).isTransferCandidate;
}

const byId = new Map<string, MatchLeg>(rows.map((r) => [r.id, r]));
const stored = new Map(
	rows.filter((r) => r.counterpartId && r.amount < 0).map((r) => [r.id, r.counterpartId!])
);

const day = (d: Date) => d.toISOString().slice(0, 10);
const label = (l: MatchLeg) =>
	`${l.accountName} ${day(l.accountingDate)} ${l.amount.toFixed(2)} "${l.description.slice(0, 38)}"`;
const show = (p: ScoredPair) =>
	`${label(byId.get(p.outId)!)}  →  ${label(byId.get(p.inId)!)}  [${p.score.toFixed(1)} ${p.reasons.join(', ')}]`;
const toPastLink = (outId: string, inId: string): PastLink => ({
	outAccountId: byId.get(outId)!.bankAccountId,
	outDescription: byId.get(outId)!.description,
	inAccountId: byId.get(inId)!.bankAccountId,
	inDescription: byId.get(inId)!.description
});

// ── Replay ───────────────────────────────────────────────────────────────────
const linked = new Map<string, ScoredPair>(); // outId → pair
const used = new Set<string>();
const past: PastLink[] = [];
const seen: Row[] = [];

for (const batch of [...new Set(rows.map((r) => r.batch))].sort()) {
	const fresh = rows.filter((r) => r.batch === batch);
	const freshIds = new Set(fresh.map((r) => r.id));
	seen.push(...fresh);
	const legs = seen
		.filter((r) => !used.has(r.id))
		.map((r) => ({
			...r,
			// A linked row is flagged by the link itself, so only its parser flag is evidence here.
			isTransfer: parserFlag(r) || (!freshIds.has(r.id) && !r.counterpartId && r.isTransfer)
		}));
	for (const pair of matchTransfers(legs, freshIds, past).links) {
		linked.set(pair.outId, pair);
		used.add(pair.outId).add(pair.inId);
		past.push(toPastLink(pair.outId, pair.inId));
	}
}

// Identical rows (same account and description) are interchangeable: swapping them is not an error.
const isTwin = (a: string, b: string) => {
	const [x, y] = [byId.get(a)!, byId.get(b)!];
	return x.bankAccountId === y.bankAccountId && x.description === y.description;
};
const same = [...linked.values()].filter((p) => stored.get(p.outId) === p.inId);
const twins = [...linked.values()].filter((p) => {
	const want = stored.get(p.outId);
	return want && want !== p.inId && isTwin(want, p.inId) && used.has(want);
});
const agreed = new Set([...same, ...twins]);
const other = [...linked.values()].filter((p) => !agreed.has(p));

console.log(`\nStored links: ${stored.size}`);
console.log(
	`Replay links: ${linked.size} — ${same.length} identical, ${twins.length} between identical twins, ${other.length} different\n`
);
for (const p of other) {
	console.log(`  ≠ ${show(p)}`);
	const want = stored.get(p.outId);
	console.log(`      stored: ${want ? label(byId.get(want)!) : 'not linked'}`);
}
for (const [outId, inId] of stored) {
	if (!linked.has(outId))
		console.log(`  – not linked: ${label(byId.get(outId)!)}  →  ${label(byId.get(inId)!)}`);
}

// ── A new file against today's links ─────────────────────────────────────────
const path = process.argv.find((a) => a.startsWith('--file='))?.slice('--file='.length);
if (path) {
	const { profileId, result } = await uploadAndParse(
		new File([readFileSync(path)], basename(path))
	);
	const institutionName = getProfile(profileId)?.displayName ?? profileId;
	const incoming: MatchLeg[] = result.rows.map((r, i) => ({
		...r,
		id: `new-${i}`,
		bankAccountId: 'new',
		accountName: institutionName,
		institutionName,
		accountType: 'bank',
		ibanLast4: null,
		counterpartyIbanLast4: r.counterpartyIbanLast4 ?? null,
		isTransfer: r.isTransferCandidate
	}));
	for (const leg of incoming) byId.set(leg.id, leg);
	const { links, suggestions } = matchTransfers(
		[...rows.filter((r) => !r.counterpartId), ...incoming],
		new Set(incoming.map((l) => l.id)),
		[...stored].map(([o, i]) => toPastLink(o, i))
	);
	const settled = new Set(links.flatMap((l) => [l.outId, l.inId]));
	const open = incoming.filter((l) => l.isTransfer && !settled.has(l.id));
	console.log(`\n${basename(path)} (${profileId}) on top of today's links: ${links.length} linked`);
	for (const p of links) console.log(`  ✓ ${show(p)}`);
	for (const pairs of suggestions.values()) for (const p of pairs) console.log(`  ? ${show(p)}`);
	for (const l of open.filter((l) => !suggestions.has(l.id)))
		console.log(`  – no match: ${label(l)}`);
}

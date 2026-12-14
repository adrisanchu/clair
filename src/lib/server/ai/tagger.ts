import { env } from '$env/dynamic/private';
import Anthropic from '@anthropic-ai/sdk';
import { AI_MODEL, TAG_MAX_TOKENS } from '$lib/constants/ai.js';
import type { CategoryKind } from '$lib/constants/categories.js';

// ─── Types ──────────────────────────────────────────────────────────────────

export interface CategoryMapping {
	csvCategory: string;
	matchedCategory: string | null;
	confidence: number;
}

/** A category offered to the tagger, with its effective reporting kind. */
export interface TagCategory {
	name: string;
	kind: CategoryKind;
}

export interface TagItem {
	id: string;
	description: string;
	amount: number;
	currency: string;
	/** User/bank memo — sent only when non-empty. */
	notes?: string | null;
	/** Payee/payer (creditorName ?? debtorName) — sent only when non-empty. */
	counterparty?: string | null;
}

export interface TagResult {
	id: string;
	category: string;
	confidence: number;
	isTransfer: boolean;
}

/**
 * `ok: false` means the model never answered (no key, network, outage, no credits) —
 * distinct from `ok: true` with empty/low-confidence results, where it answered but
 * wasn't sure. Callers use this to decide whether a row counts as "attempted".
 */
export type TagBatchOutcome =
	| { ok: true; results: TagResult[] }
	| { ok: false; reason: 'unconfigured' | 'api_error' };

// ─── Client ─────────────────────────────────────────────────────────────────

let _client: Anthropic | null = null;

function getClient(): Anthropic | null {
	if (_client) return _client;
	const key = env.ANTHROPIC_API_KEY;
	if (!key) return null;
	_client = new Anthropic({ apiKey: key });
	return _client;
}

export function isAiAvailable(): boolean {
	return !!env.ANTHROPIC_API_KEY;
}

// ─── Category Matching ──────────────────────────────────────────────────────

/**
 * Uses AI to fuzzy-match CSV category values against workspace categories.
 * Handles case differences, translations (e.g. Spanish ↔ English),
 * abbreviations, and semantic similarity.
 *
 * Falls back to case-insensitive exact matching when AI is unavailable.
 */
export async function matchCategories(
	csvCategories: string[],
	workspaceCategories: string[]
): Promise<CategoryMapping[]> {
	if (csvCategories.length === 0) return [];

	// Fallback: case-insensitive exact matching
	const client = getClient();
	if (!client || workspaceCategories.length === 0) {
		const lowerMap = new Map(workspaceCategories.map((c) => [c.toLowerCase(), c]));
		return csvCategories.map((csv) => {
			const match = lowerMap.get(csv.toLowerCase().trim()) ?? null;
			return { csvCategory: csv, matchedCategory: match, confidence: match ? 1.0 : 0 };
		});
	}

	try {
		const res = await client.messages.create({
			model: AI_MODEL,
			max_tokens: 1024,
			messages: [
				{
					role: 'user',
					content: `You are a personal finance category matcher.

I have a list of category names from a CSV bank export and a list of canonical categories from the user's workspace. Match each CSV category to the best workspace category.

Consider:
- Case differences ("GROCERIES" → "Groceries")
- Translations between Spanish and English ("Alimentación" → "Groceries", "Restaurantes" → "Restaurants")
- Abbreviations and partial matches ("restaurants & other" → "Restaurants")
- Semantic similarity ("Comida fuera" → "Restaurants", "Transporte público" → "Transport")

Workspace categories: ${JSON.stringify(workspaceCategories)}
CSV categories to match: ${JSON.stringify(csvCategories)}

Set match to null if no good match exists (confidence < 0.5).
Confidence: 1.0 for exact/trivial matches, 0.85+ for clear semantic matches, 0.6-0.84 for plausible but uncertain.`
				}
			],
			output_config: {
				format: {
					type: 'json_schema',
					schema: {
						type: 'object',
						properties: {
							mappings: {
								type: 'array',
								items: {
									type: 'object',
									properties: {
										csv: { type: 'string' },
										match: { anyOf: [{ type: 'string' }, { type: 'null' }] },
										confidence: { type: 'number' }
									},
									required: ['csv', 'match', 'confidence'],
									additionalProperties: false
								}
							}
						},
						required: ['mappings'],
						additionalProperties: false
					}
				}
			}
		});

		logUsage('matchCategories', res.usage);

		const raw = res.content[0].type === 'text' ? res.content[0].text : '{"mappings":[]}';
		const parsed = (JSON.parse(raw) as { mappings: Array<{ csv: string; match: string | null; confidence: number }> }).mappings;

		// Validate: only return matches that are in the workspace categories list
		const validNames = new Set(workspaceCategories);
		return parsed.map((r) => ({
			csvCategory: r.csv,
			matchedCategory: r.match && validNames.has(r.match) ? r.match : null,
			confidence: r.match && validNames.has(r.match) ? r.confidence : 0
		}));
	} catch (err) {
		console.error('[AI] matchCategories failed:', err);
		// Fallback to case-insensitive exact matching
		const lowerMap = new Map(workspaceCategories.map((c) => [c.toLowerCase(), c]));
		return csvCategories.map((csv) => {
			const match = lowerMap.get(csv.toLowerCase().trim()) ?? null;
			return { csvCategory: csv, matchedCategory: match, confidence: match ? 1.0 : 0 };
		});
	}
}

// ─── Transaction Tagging ────────────────────────────────────────────────────

/**
 * Classifies a batch of uncategorised transactions using AI.
 * Returns category assignments with confidence scores.
 *
 * Never throws: returns `{ ok: false }` when AI is unconfigured or the call fails.
 */
export async function tagBatch(
	items: TagItem[],
	categories: TagCategory[],
	fewShot?: string
): Promise<TagBatchOutcome> {
	if (items.length === 0) return { ok: true, results: [] };

	const client = getClient();
	if (!client) return { ok: false, reason: 'unconfigured' };

	// Map UUIDs to compact numeric IDs before sending to the model.
	// UUIDs tokenize at ~1 token/char (36 tokens each) vs 1-2 tokens for a number,
	// saving ~1700 tokens per 50-item batch. The model only echoes IDs back, so
	// there is no semantic value in sending the full UUID.
	const indexToId = new Map<string, string>(items.map((item, i) => [String(i), item.id]));
	// Optional context keys are omitted (not sent as null) to keep the payload lean.
	const remappedItems = items.map((item, i) => ({
		id: String(i),
		description: item.description,
		amount: item.amount,
		currency: item.currency,
		...(item.notes?.trim() ? { notes: item.notes.trim() } : {}),
		...(item.counterparty?.trim() ? { counterparty: item.counterparty.trim() } : {})
	}));

	try {
		const res = await client.messages.create({
			model: AI_MODEL,
			max_tokens: TAG_MAX_TOKENS,
			messages: [
				{
					role: 'user',
					content: `You are a personal finance transaction classifier for a Spanish user.
${fewShot ? `\nKnown corrections:\n${fewShot}\n` : ''}
Categories (with how each counts): ${categories.map((c) => `${c.name} (${c.kind})`).join(', ')}
Kinds: "expense" = spending; "income" = salary, interest, dividends; "investment" = buying or selling assets such as funds or stocks (neither spending nor income). The amount's sign matters: negative = money out, positive = money in. Answer with the category name only, without the kind.
Optional fields "notes" (user/bank memo) and "counterparty" (payee/payer) help disambiguate.
Classify these ${items.length} transactions:
${JSON.stringify(remappedItems)}`
				}
			],
			output_config: {
				format: {
					type: 'json_schema',
					schema: {
						type: 'object',
						properties: {
							classifications: {
								type: 'array',
								items: {
									type: 'object',
									properties: {
										id: { type: 'string' },
										category: { type: 'string' },
										confidence: { type: 'number' },
										isTransfer: { type: 'boolean' }
									},
									required: ['id', 'category', 'confidence', 'isTransfer'],
									additionalProperties: false
								}
							}
						},
						required: ['classifications'],
						additionalProperties: false
					}
				}
			}
		});

		logUsage('tagBatch', res.usage);

		const raw = res.content[0].type === 'text' ? res.content[0].text : '{"classifications":[]}';
		const parsed = (JSON.parse(raw) as { classifications: TagResult[] }).classifications;

		// Remap numeric IDs back to the original UUIDs before returning.
		// Drop any result whose ID the model hallucinated (not in indexToId).
		const validNames = new Set(categories.map((c) => c.name));
		const results = parsed
			.filter(
				(r) =>
					indexToId.has(r.id) &&
					validNames.has(r.category) &&
					typeof r.confidence === 'number'
			)
			.map((r) => ({ ...r, id: indexToId.get(r.id)! }));
		return { ok: true, results };
	} catch (err) {
		console.error('[AI] tagBatch failed:', err);
		return { ok: false, reason: 'api_error' };
	}
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function logUsage(fn: string, usage: Anthropic.Usage) {
	console.info(`[AI] ${fn}: ${usage.input_tokens} in / ${usage.output_tokens} out tokens`);
}

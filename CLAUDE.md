# Clair — Claude Code Instructions

> Read this file before every task. `features/` holds the canonical PRDs
> (`clair-prd-main/-backend/-frontend`).
>
> **Durable knowledge lives in the maintainer's Obsidian vault, not the repo:**
> `~/Code/github.com/adrisanchu/vaults/main/projects/clair/` (its own git repo) — concept/design notes
> at the root (vision, architecture, category model, multi-currency, transfers/groups, sharing…),
> one note per task under `tasks/`, and design/data-flow reference under `reference/`. When a task
> needs the "why" or a feature's build plan, look there. Before creating or updating a task note,
> read `_meta/conventions.md` in the vault root: it defines the properties and status values.

## Project

Personal finance aggregator: upload bank CSVs (or sync a bank through Enable Banking) → AI-tag transactions → export clean CSV.
Two users max (invite-only couple). Designed to scale to more users in v2 with no schema changes.

**Vision (canonical source: Obsidian vault `vision-and-mission.md`):** bring clarity to people who juggle
multiple bank providers, accounts, and currencies. Three principles: (1) **bank integrations on the user's
own terms** — upload files, or sync read-only through their own Enable Banking app (bring your own
credentials; CSV stays first-class); (2) **your data, always in control** — free import/export; (3) **extensive,
incremental features** — a single-account core loop (create account → upload CSV → dedup → AI-tag → export)
that expands with transfers, cross-currency conversions, cost groups, and split/shared accounts once a
second account joins. Clair is not a bank, a fraud-risk agency, or a financial entity, and does nothing
with user data without explicit consent.

## Stack

| Layer      | Choice                                                           |
| ---------- | ---------------------------------------------------------------- |
| Framework  | SvelteKit 2.x + **Svelte 5 runes** (strict — no legacy syntax)   |
| Language   | TypeScript strict mode throughout                                |
| Styling    | Tailwind CSS v4 (CSS `@theme` config — no `tailwind.config.ts`)  |
| Components | shadcn-svelte (already initialised — `src/lib/components/ui/`)   |
| Auth       | **Better Auth** (`better-auth ~1.4`) — `emailAndPassword` plugin |
| Database   | PostgreSQL via Docker Compose (local) / Neon (prod)              |
| ORM        | Drizzle ORM (`drizzle-orm` + `postgres` driver)                  |
| AI         | Anthropic Claude Haiku — Phase 5 only                            |
| Email      | Resend — workspace invites (`server/email.ts`)                   |
| Bank sync  | Enable Banking (PSD2 AIS), each user's own app — `server/bank-sync/` |
| Deploy     | Vercel (SvelteKit adapter)                                       |

## Critical: Svelte 5 / SvelteKit Patterns

### `$app/state` — NOT `$app/stores`

PRD code samples use `import { page } from '$app/stores'` (Svelte 4). Always use Svelte 5 syntax:

```typescript
// ✅ Svelte 5 — reactive state object, no $ prefix needed in template
import { page } from '$app/state';
page.url.pathname; // access directly

// ❌ Wrong — Svelte 4 store syntax
import { page } from '$app/stores';
$page.url.pathname;
```

### Auth client (client-side)

```typescript
import { authClient } from '$lib/auth-client';
const { data: session } = authClient.useSession();
```

## Critical: Svelte 5 Runes Only

```svelte
<!-- ✅ Correct — Svelte 5 runes -->
<script lang="ts">
	let count = $state(0);
	let doubled = $derived(count * 2);
	interface Props {
		label: string;
	}
	let { label }: Props = $props();
</script>

<!-- ❌ Wrong — never use Svelte 4 legacy syntax -->
<!-- export let | writable/readable stores | $: reactive | createEventDispatcher -->
```

## Key Files

| File                               | Purpose                                                           |
| ---------------------------------- | ----------------------------------------------------------------- |
| `src/lib/server/auth.ts`           | Better Auth config (plugins, user additional fields)              |
| `src/lib/server/db/auth.schema.ts` | **Auto-generated** by `npm run auth:schema` — never edit manually |
| `src/lib/server/db/schema.ts`      | Business schema (imports + re-exports auth schema)                |
| `src/lib/server/db/index.ts`       | Drizzle client singleton                                          |
| `src/hooks.server.ts`              | Sets `locals.user` + `locals.session` via `svelteKitHandler`      |
| `src/app.d.ts`                     | TypeScript types for `App.Locals`                                 |
| `src/routes/layout.css`            | Global CSS + Tailwind v4 `@theme` design tokens                   |
| `compose.yaml`                     | Docker Compose for local dev Postgres                             |
| `compose.test.yaml`                | Docker Compose for the disposable test Postgres (`clair_db_test`) |
| `scripts/test-env/reset.sh`        | Rebuilds the test env (`npm run test:db:reset`)                   |
| `scripts/sandbox.ts`               | Isolated sandbox users on the preview DB (`npm run sandbox`)      |
| `tests/data/` + `tests/GLOSSARY.md` | All test fixtures, flat, one copy each (gitignored); glossary of contents (committed) |
| `tests/fixtures.ts`                | `fixturePath(name)` — the only way harnesses resolve fixtures     |
| `tests/run-all.ts`                 | `npm run test:all` — discovers `tests/*/run.ts` + `db-test.ts`; harnesses must exit 1 on failure |
| `scripts/seed-owner.ts`            | Creates first owner account (run once after first migration)      |
| `src/lib/shares.ts`                | `effectiveShare()` — whose money a row is (joint accounts); SQL twin `effectiveShareSql` |
| `src/lib/links.ts`                 | `netEur()` — transaction-link netting; SQL twin `linkNettingSql` (both used by `reportedEurSql`) |
| `src/lib/server/recurring-streams.ts` | Pure recurring-inflow detection (#91); DB side in `recurring-stream-detector.ts` |
| `src/lib/server/workspaces.ts`     | Membership: `isOwner(locals)`, active workspace, create/switch/rename, remove member, delete |
| `src/lib/server/invites.ts`        | Workspace invites (#22): create, revoke, accept; the sign-up gate's lookup |
| `src/lib/server/email.ts`          | Resend email (`sendEmail`, `sendInviteEmail`); prints to the console without a key |
| `src/lib/server/import/ingest.ts`  | `ingestRows()` — the import core after parsing (dedup, insert, balance, transfers, FX, streams, AI); shared by file upload and bank sync |
| `src/lib/server/bank-sync/`        | Enable Banking: `client.ts` (JWT + API), `crypto.ts` (key encryption), `credentials.ts`, `connections.ts` (bank login flow), `normalize.ts` + `hints.ts` (API row → `NormalizedTransaction`), `sync.ts` (Sync now) |

## Better Auth Patterns

### Session access (server-side)

```typescript
// +page.server.ts / +layout.server.ts / +server.ts
export const load = async ({ locals }) => {
	if (!locals.user) redirect(303, '/login');
	return { user: locals.user };
};
```

### Auth API calls (form actions)

```typescript
import { auth } from '$lib/server/auth';
import { APIError } from 'better-auth/api';

// Sign in
await auth.api.signInEmail({ body: { email, password } });

// Sign up
await auth.api.signUpEmail({ body: { email, password, name } });

// Sign out
await auth.api.signOut({ headers: event.request.headers });
```

### No separate /api/auth route needed

Better Auth is mounted via `svelteKitHandler` in `hooks.server.ts`. Do NOT create an `api/auth` route file.

### Extending the user table with custom fields

Edit `user.additionalFields` in `src/lib/server/auth.ts`, then regenerate:

```bash
npm run auth:schema   # regenerates auth.schema.ts
npm run db:generate   # creates new Drizzle migration
npm run db:migrate    # applies migration to DB
```

## Development Setup

### Environments

| Mode | Command | App URL | Database | Env files | Data |
|------|---------|---------|----------|-----------|------|
| **Test** | `npm run dev:test` | :5174 | Docker `clair_db_test` (:5433, `compose.test.yaml`) | `.env.test` (committed, no secrets) + `.env.test.local` (gitignored, real `ANTHROPIC_API_KEY`) | Disposable — fake user + fixtures from `tests/` |
| **Preview** | `npm run dev` | :5173 | Docker `clair_db` (:5432, `compose.yaml`) | `.env` (gitignored) | **Real data** destined for prod |
| **Prod** | Vercel | clair.vercel.app | Neon | Vercel env vars; `.env.prod` (gitignored) only for maintenance scripts | Real |

Vite loads `.env` then `.env.[mode]` then `.env.[mode].local` (later wins; shell vars win over all),
so `.env.test` must define every key `.env` does or the preview value leaks into test mode.
Both servers can run at once: test mode sets `AUTH_COOKIE_PREFIX="clair-test"` because browsers share
cookies across localhost ports — without it, logging into one would log you out of the other.

> ⚠️ **Never write to the preview DB directly.** Test against `clair_db_test`; when you need
> real-world data, use an isolated sandbox (below). `npm run db:migrate` targets preview (`.env`).
> Back it up before migrating: see "Back up and restore dev" in `README.md`.

#### Test — rebuild from scratch any time

```bash
npm run test:db:reset          # recreate clair_db_test, migrate, seed test@test.com + partner@test.com (test1234), import tests/ fixtures (no AI), make Caixa joint
npm run test:db:reset -- --ai  # same, but AI-tag on import (key from .env.test.local)
npm run dev:test               # http://localhost:5174
npm run test:all               # rebuild test DB + run every harness → one pass/fail (--no-reset, --filter=<text>)
npm run dev:test:https         # https://localhost:5174 (self-signed): needed for bank sync, which only redirects to https
```

`npm run dev:https` is the same for preview (https://localhost:5173). Both set `DEV_HTTPS=1`
(the basic-ssl plugin in `vite.config.ts`) and override `ORIGIN` + `BETTER_AUTH_URL` from the shell.

`scripts/test-env/reset.sh` only ever reads `.env.test(.local)` and refuses any `DATABASE_URL`
that isn't `localhost:5433`. Fixtures go through the real HTTP upload pipeline
(`scripts/test-env/seed-fixtures.ts` — edit its `ACCOUNTS` manifest to change the dataset).
DB-writing harnesses in `tests/` load env via `tests/_shims/load-test-env.ts`, which applies the
same guard. `drizzle-kit migrate` and the `tsx` scripts honour a `DATABASE_URL` set in the shell.

#### Preview — isolated sandboxes on real data

```bash
npm run sandbox -- create <name>        # new user <name>@sandbox.clair.local + its own workspace; prints password
npm run sandbox -- list
npm run sandbox -- destroy <name>       # dry run
npm run sandbox -- destroy <name> --yes # delete everything it owns (one transaction, verifies nothing else changed)
```

Sandboxes can't see real accounts (access is workspace-scoped). The script refuses non-local DBs.

#### Prod maintenance (Neon)

```bash
npm run db:verify:prod    # read-only: local migrations vs. Neon's __drizzle_migrations
npm run db:migrate:prod   # apply pending migrations to Neon (.env.prod)
```

### First time (fresh clone)

```bash
npm install
cp .env.example .env                     # fill BETTER_AUTH_SECRET (+ ANTHROPIC_API_KEY)
docker compose up -d && npm run db:migrate
npx tsx scripts/seed-owner.ts --email=you@example.com --name="Pablo" --password=yourpassword
npm run dev
npm run test:db:reset                    # optional: disposable test env
```

### Useful commands

```bash
npm run db:studio        # open Drizzle Studio (DB GUI at localhost:4983) — preview DB
npm run auth:schema      # after editing auth.ts
npm run db:generate      # after editing schema.ts — needs a TTY, run in a terminal
npm run db:migrate       # apply pending migrations to PREVIEW (.env)
npm run backtest:transfers  # read-only: replay past imports through the transfer matcher
```

## Environment Variables

```bash
DATABASE_URL="postgres://root:mysecretpassword@localhost:5432/local"
ORIGIN="http://localhost:5173"
BETTER_AUTH_SECRET="..."        # 32+ chars, generate with: openssl rand -base64 32
BETTER_AUTH_URL="http://localhost:5173"
ANTHROPIC_API_KEY="sk-ant-..."  # optional — AI tagging skips gracefully without it
RESEND_API_KEY="re_..."         # optional: invites print to the console without it; empty in .env.test
EMAIL_FROM="Clair <onboarding@resend.dev>"   # test sender: only reaches the Resend account's email
BANK_SYNC_ENCRYPTION_KEY=""     # optional: encrypts users' Enable Banking keys; bank sync hidden without it
```

## Route Structure

```
src/routes/
├── (auth)/              ← public routes
│   ├── login/              (?next= returns to a same-origin path)
│   └── invite/[token]/     (join a workspace; create an account or sign in)
├── (app)/               ← protected layout
│   ├── +layout.server.ts   ← if (!locals.user) redirect('/login')
│   ├── dashboard/
│   ├── accounts/
│   ├── transactions/
│   ├── transfers/
│   ├── insights/
│   ├── upload/
│   ├── bank-sync/callback/  ← Enable Banking sends the user back here (code+state → session → account pick)
│   ├── export/
│   ├── settings/        ← the workspace's data rules: categories, cost groups, links
│   ├── workspace/       ← the active workspace: name, members, invites, delete
│   └── account/         ← the person: name, password, theme, sessions, their Enable Banking app
└── api/                 ← always check locals.user at the top of every handler
```

## Schema Structure

- **`auth.schema.ts`** (auto-generated): `user`, `session`, `account`, `verification`
- **`schema.ts`** (business tables): `workspaces`, `bankAccounts`, `transactions`, etc. — re-exports auth schema
- Who belongs where: `workspace_members` (role per workspace) + `invites` (pending, hashed tokens)
- Whose money: `bank_account_members` (account split) + `transaction_shares` (per-transaction override);
  relations between rows: `transaction_links` (paybacks/refunds); income detection: `recurring_streams`
- Bank sync: `bank_sync_credentials` (one per user, key encrypted), `bank_connections` (an Enable Banking
  session), `bank_account_links` (which bank account feeds a Clair account), `bank_auth_requests` (hashed
  `state` in flight); `csv_uploads.source` (`file | bank_sync`) and `transactions.provider_ref`
- All business tables reference `user.id` (from auth schema — singular, not plural)
- Custom user field `workspaceId` (the workspace the user has open) lives in `auth.ts` → `user.additionalFields`;
  membership and role are in `core.workspace_members`, not on the user
- Never put `passwordHash` on the user table — Better Auth stores passwords in the `account` table

## Design System

- **Primary colour:** pink-500 (`#ec4899`)
- **Positive amounts:** `text-success-600` | **Negative amounts:** `text-danger-600`
- **Fonts:** Inter (sans) + JetBrains Mono (mono)
- Always use `<Amount>` component for monetary values (`font-mono tabular-nums`)
- Design aesthetic: Mynt/Revolut — crisp white, generous whitespace, bold monospace numbers
- No gradients, glassmorphism, dark-by-default, or heavy custom animations
- Design tokens defined in `src/routes/layout.css` using Tailwind v4 `@theme` directive
- **Dark mode:** `.dark` in `layout.css` redefines the same token names, so use tokens rather than
  `dark:` variants or raw colours (`bg-white`, `amber-*`). A new colour token needs a dark value.
  - Fills under white text: `*-500` or `*-solid` (`bg-danger-solid`), never 600/700, which turn pale in dark.
  - Selected pill on a `bg-surface-sunken` track: `bg-surface-selected`.
  - `npx tsx tests/theme_contrast/run.ts` checks coverage and contrast.

## Bank Profile IDs

Planned set: `revolut_eu` · `caixabank_es` · `bankinter_es` · `bbva_es` · `myinvestor_es` · `traderepublic` · `pluxee_es`

**Implemented parsers** (`src/lib/server/parsers/profiles/`): `revolut_eu` (CSV), `bankinter_es` (XLSX),
`caixabank_es` (legacy binary `.xls`, read by SheetJS through the XLSX path), `myinvestor_es`
(`;`-delimited CSV, Spanish amounts pinned via `decimalSeparator`), `traderepublic` (quoted CSV, gross
amounts with separate fee and tax, securities), `pluxee_es` (Pluxee restaurant card XLSX, header on
row 15, negative debits). `bbva_es` is not yet built.

## Build Phases

> Status checked against the code on 2026-12-17. Verify against
> `src/` before trusting — this table drifts.

| Phase | Description                                                | Status       |
| ----- | ---------------------------------------------------------- | ------------ |
| 1     | Scaffold, Docker, schema, Better Auth, login, invite, seed | **Complete** — invites by email (#22), sign-up only by invite |
| 2     | Bank account CRUD + `visibility` sharing model             | **Complete** |
| 3a–d  | CSV parsers + full upload pipeline (dedup, balance, enrich)| **Partial** — pipeline done; `revolut_eu`, `bankinter_es`, `caixabank_es`, `myinvestor_es`, `traderepublic`, `pluxee_es` parsers exist (no BBVA) |
| 4     | Transaction list + detail panel + transfer linking         | **Complete** |
| 5     | AI tagging via Claude Haiku                                | **Complete** — `ai/tagger.ts` + `ai/auto-tag.ts` |
| 6     | CSV export                                                 | **Complete** |
| 7     | Settings, upload history, mobile polish, empty states      | In progress — upload history and empty states done; members and account live in /workspace and /account; CSV columns tab missing (#13) |
| —     | Multi-currency (FX conversions, EUR-unified reporting)     | **Complete** — `currency-converter.ts`, `currency_conversions` |
| —     | Transfers page + cost groups                               | Transfers **complete**; cost groups **complete** as one label per transaction (`cost_groups` table, `transactions.cost_group`); netting reimbursements **complete** as transaction links |
| —     | Joint accounts + Me / Household lens; recurring income streams (#91) | **Complete** — `bank_account_members`, `transaction_shares`, `recurring_streams` |
| —     | Workspaces: several per user, switcher, admin page, invites | **Complete** — `workspace_members`, `/workspace`, `/account` |
| —     | Bank sync via Enable Banking (bring your own app)          | **Built** — Bankinter (verified on real data), CaixaBank and Revolut (unverified) |

## Design Decisions

### Constants and magic numbers

All shared constants live in `src/lib/constants/` as separate files grouped by domain (e.g. `colors.ts`, `ai.ts`). This path is available to both server and client code, so a single file can be imported by server modules (`$lib/server/`) and Svelte components alike — no duplication needed.

- Do **not** define magic numbers inline in a module and re-export them as if they were that module's API.
- Do **not** duplicate constants in a sibling `constants.ts` inside a component folder — import from `$lib/constants/` instead.
- Server-only constants (e.g. a model ID, a batch size) can still live in `$lib/constants/` — being importable from the client doesn't mean the client must use them.

### Category kind (expense / income / investment)

Each category has a `kind` that decides how its rows count in reports. Top-level categories always
carry one (DB `CHECK categories_top_level_kind_chk`); a subcategory's `null` means "same as parent".
**Effective kind = own ?? parent's ?? `expense`**; a label with no category row also counts as expense.

- Shared rules live in `$lib/constants/categories.ts`: `effectiveKind()` and `kindAfterMove()`
  (re-nesting never changes a category's effective kind). SQL twin: `effectiveKindSql` in
  `queries.ts` (looks the effective label up in the row's account's workspace).
- Spending (insights donut/timeline/cost-group detail, the Expenses tab + its count) = expense-kind
  only. Never test category *names* (the old `INCOME_CATEGORY` is gone).
- Investments: net invested = −Σ investment-kind rows (purchases − sales, cost basis);
  returns = income-kind rows under an investment-kind top-level. `buildInvestmentSeries()`
  (insights) and `queryNetInvested()` (account cards). No market value — cash movements only.
- Transfers are **not** a kind: they relate two rows and stay in `transactions.isTransfer`
  (an unlinked transfer is an orphan to pair; an investment has no counterpart to link).
- The dashboard rolling balance does not use kinds yet (a flows chart is planned).
- **Where the kind shows**: category pickers grouped by kind (`CategoryOptions`), a glyph on
  income/investment chips, "Counts as…" in the transaction sheet, Income / Investments views
  in the Transactions Filters panel (`kindRowsSql`), the Insights Earned · Spent · Invested · Left over strip
  (`buildMoneySummary`, Spent = the donut total) and Settings grouped by kind (drags stay
  inside a group). Shared pieces: `KindMark` (the one glyph per kind), `groupCategoriesByKind`,
  `kindOfLabel`.

### Transfer matching

`matchTransfers()` in `src/lib/server/transfer-matcher.ts` (pure, no DB) decides which rows are two
sides of one transfer. `detectAndLinkTransfers()` in `transfer-detector.ts` loads the rows, writes
the links and returns the open options.

- **Eligible:** different accounts, same currency, mirrored amount, ≤ 3 days apart, posted, no
  Bizum. **Either** leg may carry `isTransfer`, and either may be the new one: banks often label
  only their own side, and the AI flags rows *after* detection has run.
- **Evidence** (`TRANSFER_SCORE` in `$lib/constants/transfers.ts`): the other party's IBAN digits
  matching the account's `iban_last4` (a mismatch counts for nothing), shared person name, one leg
  naming the other's bank, past links for the same description, ATM + cash account, both flagged,
  days apart (by `movementDate()` in `$lib/datetime.ts`: the earlier of booking and value date, since
  Bankinter books weekend and late-night payments days later). A pair is linked only when it scores enough AND clearly beats every competing pair.
  Otherwise it's a suggestion in the import results.
- **After changing a rule or weight**, run `npm run backtest:transfers` (read-only replay of every
  past import against the stored links; `-- --file=<export>` also tries a new file).
- The AI never sets `isTransfer` on person-to-person payments (`PERSON_TO_PERSON_PATTERN`): they are
  real spending, and transfers are excluded from reports.

### Recurring income streams (#91)

Payslips used to vanish from income: Bankinter words them "TRANSF NOMIN /…", which `preCategorize`'s
`/\bTRANS/` flagged as transfers. Two layers fix it:

- **Income wording wins** (`INCOME_DESCRIPTION_PATTERN` in `$lib/constants/income.ts`): an *inflow*
  reading like a payslip, tax refund, pension or benefit is never a transfer candidate, even if the
  bank's type column says so.
- **Recurring streams**: after transfer detection, every import (and the on-demand "Find recurring
  payments" button on /transfers, `POST /api/recurring-streams/detect`) runs `refreshStreamSuggestions()` over
  the workspace's unlinked inflows: same key (`streamKey()`: payer, else description without numbers),
  weekly/biweekly/monthly cadence, stable amount *at its current level* (a contribution that drops
  from 1,000 to 500 is still one stream). Suggestions appear on /transfers; the user files a stream as
  **income** (rows lose `isTransfer`, get an income-kind `categoryOverride`) or **transfer** (stay
  movements). Decisions are never overwritten and later imports apply them (`applyConfirmedStreams`).
- Never decide income from `kind='income'` alone while transfer flags can be wrong.

### Joint accounts and the Me / Household lens

`visibility` says who can **see** an account; `bank_account_members` says whose **money** it is.

- Members split an account equally (1/n, `share` null) unless shares are set (all set, summing to 1).
  An account without member rows is 100% its owner's. New accounts get their owner as sole member.
- A member other than the owner keeps the account at `visibility='full'` (the API sets it and refuses
  to lower it), so the existing access helpers already give members full access.
- `transaction_shares` overrides the split for one transaction ("only mine"); a member without a row
  in an override has 0. Not allowed on transfer/conversion legs or opening balances.
- Rule: `effectiveShare()` in `$lib/shares.ts`; SQL twin `effectiveShareSql()` in `queries.ts`.
- **Reports**: `reportedEurSql(lens)` is the single value every spending/income aggregation sums:
  face EUR + link netting, × the user's share in the `me` lens (rows with share 0 drop out).
  `household` = every accessible account at face value. Insights shows the toggle when the
  workspace has more than one member. Balances, net worth and per-account cost basis keep `amount`.

### Transaction links (paybacks and refunds)

An inflow that pays back an outflow — a friend's Bizum for a shared dinner, a shop refund — is a
**link**, not a transfer (transfers: two own accounts, mirrored amounts, net zero).

- `transaction_links`: `from` (inflow) → `to` (outflow), type `reimburses | refunds`, optional
  `amount` = part of `from` in its currency (null = all). Same or different account, any currency,
  many-to-many (one transfer can cover a dinner and two taxis).
- Netting (`netEur()` in `$lib/links.ts`, SQL twin `linkNettingSql`): `to` counts `eur + Σ received`,
  `from` counts `eur − Σ given`; allocations are valued at `from`'s own EUR rate. `planLink()`
  decides what a new link stores: `from` can't give more than it has left, `to` never flips sign.
- **Payback tolerance** (`workspaces.link_tolerance_eur`, default 1 €, Settings → Links): a payback
  larger than what's left of the expense by up to this much is capped at the expense's cost, the
  difference staying on the payback (66,99 € fee, 67 € back → fee 0, payback +0,01). Beyond it the
  link is refused. An empty amount on a partly used payment stores what's left, never null.
- Linking an orphan `isTransfer` inflow clears its flag. Linked transfer/conversion legs and opening
  balances can't be linked. A link's other side on an account the viewer can't see is shown masked.
- **Picker ranking** (`rankLinkCandidates` in `server/link-ranking.ts`, weights `LINK_SCORE`): amount
  fit against what's still open (exact within tolerance ≫ a part, scaled; an even 1/n share scores
  extra), a shared significant word, the same description pair linked before; days apart only
  breaks ties. Settled rows drop out.
- **Table**: `queryTransactions` returns `link` (linked ids, net EUR, share settled) per row, from
  the same `reportedEurSql`. `LinkHint` (green badge, ring = share settled) sits beside T/C; the
  amount keeps the bank figure with a "net" line under it.
- These replace #48's planned `settlement` groups; cost groups stay a plain label.

### Workspaces and membership

A user can belong to several workspaces (Personal, Business…) and has a role in each.

- `core.workspace_members` (`owner | member`) is the only source of membership and role.
  `auth.user.workspace_id` just points at the workspace the user has open, for every device at once.
- `hooks.server.ts` resolves that pointer per request (`resolveActiveWorkspace`): a stale one (removed,
  deleted) moves to the user's oldest membership, or to none. It sets `locals.workspace` (id, name,
  role) and keeps `locals.user.workspaceId` in step, so existing `locals.user.workspaceId` reads stay
  scoped. Owner-only endpoints check `isOwner(locals)`; the access helpers in `db/access.ts` also
  require membership of the active workspace.
- **Cap:** members + pending invites ≤ `MAX_WORKSPACE_MEMBERS` (2) in `$lib/constants/workspaces.ts`.
- **Invites** (`server/invites.ts`): owner only; the raw token is only in the link, the table keeps
  its SHA-256; 7 days, one use, revocable. `/invite/[token]` creates the account or joins a signed-in
  user whose email matches. **Sign-up is invite-only**: Better Auth's `databaseHooks.user.create.before`
  refuses an email without a pending invite (seed scripts use their own auth instance).
- **Leaving / removing:** never the last owner, never while the person owns bank accounts in the
  workspace; their `bank_account_members` and `transaction_shares` rows there go, and explicit
  account splits reset to equal. **Deleting** a workspace needs it empty of bank accounts and another
  workspace to land on.
- **Email** (`server/email.ts`): Resend when `RESEND_API_KEY` is set, else printed as `[email:dev]`.
  `onboarding@resend.dev` only delivers to the Resend account's own email; anyone else needs a
  verified domain (not `*.vercel.app`).

### Bank sync (Enable Banking)

Read-only PSD2 account information through Enable Banking, as a second source next to file upload.

- **Bring your own app.** Each user registers their own Enable Banking app (free "restricted
  production": only accounts they linked, personal use) and pastes the App ID + private key in
  `/account`. Stored per **user** in `bank_sync_credentials`, the key AES-256-GCM-encrypted under
  `BANK_SYNC_ENCRYPTION_KEY` and never sent to the client. No Clair-wide Enable Banking secret exists.
- **One import core.** `normalize.ts` turns API rows into `NormalizedTransaction`s and `ingestRows()`
  does the rest, exactly as for a file. Per-bank behaviour is in `bank-sync/hints.ts`; only profiles in
  `BANK_SYNC_PROFILES` offer Connect. A sync run is a `csv_uploads` row with `source = 'bank_sync'`.
- **Dedup across sources.** `entry_reference` goes to `transactions.provider_ref`, never `external_id`
  (phase 0b would split a file row from its synced twin). Synced rows match file rows by amount and a
  ±2-day window, description ignored (phase 4); on a match the ref and counterparty are attached.
- **Manual sync only** (`POST /api/accounts/[id]/sync`): no cron. The connection signs with the
  credentials of whoever connected it, so a joint-account member can press Sync now.
- **Account description**: `name` in Enable Banking is the holder, not the account. The picker and the
  account card title a bank account by `product` (`bankAccountTitle()`), show its balance, and
  `bank_account_links` keeps product, type, IBAN digits, last bank balance and the last sync's summary.
- **Synced rows are the bank's data, never edits**: `computeEnrichmentDelta` returns nothing for a row with a
  `providerRef`, so a sync never overwrites notes/category a user wrote (the round trip is for files).
  Phase 0c refreshes a description only between two synced rows (`syncSource = 'bank_sync'`).
- **Review rows get a second chance**: when a sync meets its own earlier *review* row by `providerRef`,
  phase 0c holds it aside and re-runs the row through the other phases; if it finds its file twin, the
  twin takes the ref and the review row is deleted (`removeSupersededReview`: only if untouched —
  no category/city/cost group, notes only the bank's, no pair, shares or links). Otherwise it stays.
- **AI after dedup**: `autoTagUpload` only sees rows the run inserted, minus `status = 'review'` (possible
  duplicates are tagged once the user keeps them).
- **History**: banks share more than 90 days only for about an hour after the bank login
  (`HISTORY_WINDOW_MIN`, measured from `bank_connections.created_at`; stricter banks set
  `historyWindowMin` in their hints: Revolut 5). In practice, Revolut history older than 90 days
  comes from the CSV export; bank sync keeps the account current if synced at least every 90 days. The first sync and "Fetch older
  history" call `strategy=longest` with **no** `date_from` (it would be a hard floor); later syncs read
  since `synced_through` minus `SYNC_OVERLAP_DAYS`. Outside the window a history run returns
  `needsFreshLogin` (preview: 412) and the card logs in again with `purpose` = `history` /
  `preview_history`, which the callback passes back as `?then=` to run it. `history_from` keeps how far
  back the bank went.
- **Preview** (`POST /api/accounts/[id]/sync/preview`, `server/bank-sync/preview.ts`): the last 90 days run
  through the same conversion and `classifyBatch` as a sync, writing nothing, so the user checks rows,
  vendors, merchant types (`$lib/constants/mcc.ts`; the API has no bank categories) and card statements
  (`CARD_STATEMENT_PATTERN`) before the first sync.
- **Redirect URLs must be https** (Enable Banking rejects `http://`, localhost included): locally use
  `npm run dev:https` / `dev:test:https`. Registered: `https://localhost:5173|5174/bank-sync/callback`
  and the Vercel one.
- **Redsys banks** (most of Spain) allow one active authorization per bank login: connecting the same
  login again ends the earlier session. A reconnect maps accounts back by `identification_hash`.
- The mapping and its open questions are in `src/lib/server/parsers/README.md` ("API sources").

### Securities and tax

A broker row has a cash side (`transactions`) and an asset side (`transaction_securities`, 1:1,
cascade delete): event type, ISIN, name, asset class, shares, execution price. Filled by
`traderepublic`; other brokers' exports don't carry it.

- Net `amount` = gross − `fee` − `tax`. `tax` is signed (negative = refund), `fee` is not.
- A position is buys − sells. **Never add up dividend rows**: their `shares` is the quantity held.
- There is no market price anywhere, so no portfolio value or unrealised gain can be shown.
- The AI never sets `isTransfer` on a row with a security.

### AI availability check

`isAiAvailable()` in `src/lib/server/ai/tagger.ts` checks only that `ANTHROPIC_API_KEY` is set. A more accurate name would be `isAiConfigured()`. It does **not** guarantee the key is valid, that the account has credits, or that Anthropic's API is reachable.

The real runtime guard is the `try/catch` inside each function in `tagger.ts`: on any failure they never throw. `matchCategories` falls back to an exact-match mapping; `tagBatch` returns `{ ok: false, reason }` (vs `{ ok: true, results }` when the model answered, even if unsure), so callers can tell "AI down" from "AI not confident" and the upload flow never breaks.

### AI tagging flow (upload + on demand)

- **Candidates** = `untaggedWhere()` in `src/lib/server/db/queries.ts`: no `categoryOverride` / `category` / `categoryAI`, not a transfer or conversion leg, not an opening balance. One rule shared by upload tagging, the in-app run, the untagged counts and the Transactions "Untagged" tab.
- **`ai_tag_attempted_at`** is set on every row of a batch the model *answered* (tagged or skipped as low-confidence), never when the call failed. `freshOnly` (null attempt) drives the passive toast offer; the manual Auto-tag button also retries attempted rows.
- **Engine:** `tagRows()` in `src/lib/server/ai/auto-tag.ts`. Writes are guarded (`… AND category_override IS NULL …`) so a category the user sets mid-run is never overwritten. `autoTagUpload()` (import) and `autoTagChunk()` (in-app) are thin wrappers; `countUntagged()` feeds `+layout.server.ts` (`depends('app:untagged')`).
- **In-app runs:** `POST /api/ai/tag` tags ONE batch (`TAG_BATCH_SIZE`) per request and returns a keyset `nextCursor`; the client loop `autoTagRun` (`src/lib/ai/auto-tag-run.svelte.ts`) follows it, so requests stay short on serverless and the UI gets per-batch progress. A failed AI call returns 200 + `aborted` with the cursor unchanged.
- **UI:** `AutoTagButton` (Transactions header), `AutoTagToast` (one sonner toast, id `auto-tag`, offer → progress → result/error; mounted logic in `(app)/+layout.svelte`), `AiMark` (the AI glyph) on AI-suggested category chips.

**Things to improve later:**
- Rename `isAiAvailable` → `isAiConfigured` for accuracy, or introduce a lightweight `/api/ai/status` health-check endpoint that caches the result of a real test call.
- The `aiAvailable` flag passed from `+layout.server.ts` to the frontend is a weak signal — consider gating UI elements on observed AI results rather than the presence of a key.

## Coding Rules

1. `$props()` with inline interface — never `export let`
2. `$state()` / `$derived()` / `$effect()` — never `svelte/store`
3. Never edit `auth.schema.ts` directly — always regenerate via `npm run auth:schema`
4. Always scope DB queries to the authenticated user's workspace
5. Use `locals.user` for auth checks — not `locals.auth()`
6. API routes: check `locals.user` at top, throw `error(401)` if absent
7. All amounts use the `<Amount>` component — never raw number strings
8. Svelte 5: use `{@render children()}` for slots, `import type { Snippet }` for typed slots

## Git Rules (very important)

1. **No local commits.** Never run `git commit` (or amend/rebase to create commits) unless the user
   explicitly asks for that specific commit. Leave changes in the working tree for the user to review.
2. **No co-author or AI attribution.** Never add `Co-Authored-By:` trailers, "Generated with Claude
   Code" footers, or any similar mention to commit messages or PR bodies.

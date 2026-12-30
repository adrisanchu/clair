# Clair

Personal finance aggregator for couples. Upload bank CSVs or sync your banks directly, let AI tag your transactions, and export a clean unified CSV — all in a private, invite-only app.

## Vision

Clair brings clarity to the finances of individuals and families who juggle multiple bank providers. When transactions live across different accounts, with different categorizations, or even in different currencies, it's hard to put the numbers together and answer everyday questions like _"How much did I spend on groceries over the past 3 months?"_ or _"What can I cut right now to save more this year?"_. Clair pulls it all into one place so those patterns become obvious.

Three principles guide the product:

1. **Bank integrations on your own terms.** Upload your own files, or sync your banks read-only through your own [Enable Banking](https://enablebanking.com) app: Clair never holds a shared licence, and anyone self-hosting it brings their own credentials. File import stays first-class.
2. **Your data, always in control.** Import, process, and export freely, so you can keep working with your data from whatever tool you prefer.
3. **Extensive, incremental features.** Start simple with a single account, and unlock more as your setup grows.

### Feature ladder

Single account — the core loop:

1. Create a bank account
2. Upload bank CSVs
3. Auto-detect duplicated transactions within the account
4. AI-tag transactions
5. Export a clean CSV

Once a second account joins:

- **Transfers between accounts** — link a transaction to its counterpart in another account so the pair nets out instead of counting as separate income and expense.
- **Cross-currency conversions** — derive an FX rate from a linked transfer and apply it to the rest of that period's expenses.
- **Cost groups** — group transactions across accounts and categories to understand a habit or a one-off project (e.g. a trip).
- **Split transactions & account sharing** — invite collaborators with view-only or view-and-edit access, for families and companies sharing expenses across owners.

### What Clair is not

Clair is not a bank, a fraud-risk agency, or a financial entity — it's a tool to organize your personal finances. It does nothing with your data unless you consent: the AI tagging model may learn from other users' categorizations, but only from those who opt in to sharing.

## Stack

| Layer      | Choice                                            |
| ---------- | ------------------------------------------------- |
| Framework  | SvelteKit 2.x + Svelte 5 runes                    |
| Language   | TypeScript (strict)                               |
| Styling    | Tailwind CSS v4                                   |
| Components | shadcn-svelte                                     |
| Auth       | Better Auth ~1.4 (email + password)               |
| ORM        | Drizzle ORM + `postgres` driver                   |
| Database   | PostgreSQL — Docker Compose (local) / Neon (prod) |
| AI         | Anthropic Claude Haiku (Phase 5)                  |
| Email      | Resend (invite flow)                              |
| Deploy     | Vercel                                            |

## Quickstart

### Prerequisites

- Node.js 20+
- Docker (for local Postgres)

### First-time setup

```bash
# 1. Start the database
docker compose up -d

# 2. Install dependencies
npm install

# 3. Copy and fill in environment variables
cp .env.example .env   # then edit .env

# 4. Generate the Better Auth schema and run migrations
npm run auth:schema
npm run db:generate
npm run db:migrate

# 5. Seed the owner account (run once)
npx tsx scripts/seed-owner.ts --email=you@example.com --name="Your Name" --password=yourpassword

# 6. Start the dev server
npm run dev
```

### Daily workflow

```bash
docker compose up -d   # ensure DB is running
npm run dev
```

## Local database environments

Two independent Postgres containers share the same image but use separate volumes so they can run side by side:

| Environment | Compose file | Container | Host port | Purpose |
|-------------|-------------|-----------|-----------|---------|
| **Dev** | `compose.yaml` | `clair_db` | 5432 | Primary workspace with real data (close-to-prod) |
| **Test** | `compose.test.yaml` | `clair_db_test` | 5433 | Empty DB for testing new features / breaking changes |

### Running against dev (default)

```bash
docker compose up -d
npm run dev                 # uses DATABASE_URL from .env (port 5432)
```

### Back up and restore dev

Take a backup before applying a migration or anything else that could lose data. It only reads the
database, so the app can stay running. Backups hold real financial data: keep them outside the repo.

```bash
mkdir -p ~/clair-backups
docker exec clair_db pg_dump -U root -d local -Fc > ~/clair-backups/clair-preview-$(date +%Y%m%d-%H%M%S).dump
```

Restore into a **new** database, never over the live one, and check it before switching to it:

```bash
docker exec clair_db createdb -U root restore_tmp
docker exec -i clair_db pg_restore -U root -d restore_tmp --exit-on-error < ~/clair-backups/<file>.dump
```

### Running against test

```bash
docker compose -f compose.test.yaml up -d
DATABASE_URL="postgres://root:mysecretpassword@localhost:5433/local" npm run dev
```

### First-time test DB setup

```bash
docker compose -f compose.test.yaml up -d

# Apply migrations
for f in drizzle/migrations/0*.sql; do
  sed 's/--> statement-breakpoint//g' "$f" | docker exec -i clair_db_test psql -U root -d local
done

# Seed a test user
DATABASE_URL="postgres://root:mysecretpassword@localhost:5433/local" \
  npx tsx scripts/seed-owner.ts --email=test@test.com --name="Test" --password=test1234

# Optional: a second workspace member (joint accounts, Me / Household lens)
DATABASE_URL="postgres://root:mysecretpassword@localhost:5433/local" \
  npx tsx scripts/seed-member.ts --email=partner@test.com --name="Partner" --password=test1234 --workspace-of=test@test.com
```

### Tear down test (without affecting dev)

```bash
docker compose -f compose.test.yaml down -v
```

## Useful commands

| Command                  | Description                                           |
| ------------------------ | ----------------------------------------------------- |
| `npm run dev`            | Start dev server at `localhost:5173`                  |
| `npm run build`          | Build for production                                  |
| `npm run preview`        | Preview the production build                          |
| `npm run auth:schema`    | Regenerate `auth.schema.ts` after editing `auth.ts`   |
| `npm run db:generate`    | Generate a new Drizzle migration after schema changes |
| `npm run db:migrate`     | Apply pending migrations to the database              |
| `npm run db:studio`      | Open Drizzle Studio (DB GUI) at `localhost:4983`      |
| `docker compose down -v` | Destroy the dev DB and all data (full reset)          |

## Environment variables

```bash
DATABASE_URL="postgres://root:mysecretpassword@localhost:5432/local"
ORIGIN="http://localhost:5173"
BETTER_AUTH_SECRET=""        # generate: openssl rand -base64 32
RESEND_API_KEY="re_..."          # optional: without it, emails print to the server console
EMAIL_FROM="Clair <onboarding@resend.dev>"
ANTHROPIC_API_KEY="sk-ant-..."   # optional: AI tagging skips without it
BANK_SYNC_ENCRYPTION_KEY=""      # optional: enables bank sync. openssl rand -base64 32
```

### Bank sync (Enable Banking)

Clair can read transactions straight from a bank (PSD2 account information, read-only) instead
of a file upload. There is no shared Clair app: every person registers their own free Enable
Banking application and pastes it into Clair, so nobody pays and anyone can self-host.

On the server, set `BANK_SYNC_ENCRYPTION_KEY` (32 random bytes, `openssl rand -base64 32`): it
encrypts the keys people paste. Without it, bank sync is hidden. Changing it makes every stored
key unreadable, and people paste theirs again. `.env.test` carries a test-only key.

Each person, once:

1. Sign up at [enablebanking.com](https://enablebanking.com/sign-in/) and open
   Control Panel → Applications.
2. Create a **Production** application. Let the browser generate the key: it downloads a `.pem`
   named after the App ID.
3. Add the redirect URLs, one per line. Enable Banking only accepts `https://` (an `http://` URL
   fails with "uses unsupported scheme"), `localhost` included:
   ```
   https://clair.vercel.app/bank-sync/callback
   https://localhost:5173/bank-sync/callback
   https://localhost:5174/bank-sync/callback
   ```
   Clair shows the exact URL for the address you're on under **Your account → Bank sync**.
4. Choose **Activate by linking accounts** and link the accounts to sync. This free "restricted"
   mode only reaches accounts you link yourself, for personal use.
5. In Clair, paste the App ID and the `.pem` under **Your account → Bank sync**. Clair tests them
   against Enable Banking before saving.

Locally, run the dev server over https so the bank can send you back: `npm run dev:https`
(preview, `https://localhost:5173`) or `npm run dev:test:https` (test, `https://localhost:5174`).
They use a self-signed certificate: accept the browser warning once. They also set `ORIGIN` and
`BETTER_AUTH_URL` to the https address, so log in again there (cookies are per scheme).

Then open a Bankinter, CaixaBank or Revolut account in Clair → **Connect bank**, log in at the bank, and
use **Sync now** whenever you want new transactions. Banks share more than the last 90 days only
for a short time after you log in (Revolut: a few minutes), so for older history import the bank's
CSV export once; duplicates between the two are matched. After that, syncing at least every 90
days leaves no gaps. The consent lasts up to 180 days; Clair
warns before it ends. Other banks follow as their sync is verified.

### Email (Resend)

Clair emails workspace invites through [Resend](https://resend.com). Without `RESEND_API_KEY`,
every email is printed to the server console as `[email:dev]`, and the invite link can still be
copied from the app. The test env (`.env.test`) always leaves the key empty.

To send real email from the preview environment (`npm run dev`):

1. Create an API key in Resend → API Keys (sending access is enough).
2. Put it in `.env` as `RESEND_API_KEY`, keep `EMAIL_FROM="Clair <onboarding@resend.dev>"`, and
   restart the dev server.
3. Invite the email that owns your Resend account: Resend's test sender only delivers there.

Inviting anyone else needs a sending domain verified in Resend (Domains → add a subdomain such as
`mail.<your-domain>` and create the DNS records it lists), with `EMAIL_FROM` on that domain. A
`*.vercel.app` domain can't be verified. Do this before inviting people on production.

#!/usr/bin/env bash
# Rebuilds the disposable TEST environment from scratch:
#   1. destroys + recreates the `clair_test` compose project (container clair_db_test, :5433)
#   2. applies every Drizzle migration (real drizzle-kit, so __drizzle_migrations is populated)
#   3. seeds the fake owner  test@test.com / test1234  (+ workspace + default categories)
#   4. imports fixtures from tests/ through the real upload pipeline (scripts/test-env/seed-fixtures.ts)
#
# Never touches the PREVIEW DB (compose.yaml / clair_db): env comes only from .env.test
# (+ .env.test.local) and the script refuses any DATABASE_URL that isn't localhost:5433.
#
#   npm run test:db:reset            # fixtures land UNTAGGED (no AI calls) — default
#   npm run test:db:reset -- --ai    # also AI-tag on import (uses the key in .env.test.local)
set -euo pipefail
cd "$(dirname "$0")/../.."

WITH_AI=0
for arg in "$@"; do
	case "$arg" in
		--ai) WITH_AI=1 ;;
		*) echo "Unknown argument: $arg" >&2; exit 1 ;;
	esac
done

# ── Test env only ────────────────────────────────────────────────────────────
set -a
# shellcheck disable=SC1091
source .env.test
# shellcheck disable=SC1091
[ -f .env.test.local ] && source .env.test.local
set +a

case "$DATABASE_URL" in
	*@localhost:5433/* | *@127.0.0.1:5433/*) ;;
	*) echo "Refusing to run: DATABASE_URL is not the test DB (localhost:5433)." >&2; exit 1 ;;
esac

COMPOSE=(docker compose -f compose.test.yaml)

echo "→ Recreating test DB (compose project clair_test)…"
"${COMPOSE[@]}" down -v
"${COMPOSE[@]}" up -d --wait

echo "→ Applying migrations…"
npx drizzle-kit migrate

echo "→ Seeding test user…"
npx tsx scripts/seed-owner.ts --email=test@test.com --name="Test" --password=test1234
echo "→ Seeding partner (second workspace member)…"
npx tsx scripts/seed-member.ts --email=partner@test.com --name="Partner" --password=test1234 --workspace-of=test@test.com
PARTNER_ID=$(docker exec clair_db_test psql -U root -d local -tAc "SELECT id FROM auth.\"user\" WHERE email = 'partner@test.com'")

# ── Fixtures via a throwaway dev server on its own port ─────────────────────
SEED_PORT=5199
SEED_URL="http://localhost:$SEED_PORT"
SEED_LOG="${TMPDIR:-/tmp}/clair-test-seed-server.log"
[ "$WITH_AI" = 1 ] || ANTHROPIC_API_KEY=""

echo "→ Starting seed server on :$SEED_PORT (AI tagging: $([ -n "$ANTHROPIC_API_KEY" ] && echo on || echo off))…"
ORIGIN="$SEED_URL" BETTER_AUTH_URL="$SEED_URL" ANTHROPIC_API_KEY="$ANTHROPIC_API_KEY" \
	./node_modules/.bin/vite dev --mode test --port "$SEED_PORT" --strictPort >"$SEED_LOG" 2>&1 &
SERVER_PID=$!
trap 'kill "$SERVER_PID" 2>/dev/null || true' EXIT

for _ in $(seq 1 60); do
	curl -sf -o /dev/null "$SEED_URL/login" && break
	if ! kill -0 "$SERVER_PID" 2>/dev/null; then
		echo "Seed server exited early — log: $SEED_LOG" >&2
		tail -20 "$SEED_LOG" >&2
		exit 1
	fi
	sleep 1
done

echo "→ Importing fixtures…"
npx tsx scripts/test-env/seed-fixtures.ts --base-url="$SEED_URL" --joint-with="$PARTNER_ID"

echo "→ Summary"
docker exec clair_db_test psql -U root -d local -c "
SELECT b.display_name AS account, b.currency, count(t.id) AS txs,
       count(t.id) FILTER (WHERE COALESCE(t.category_override, t.category, t.category_ai) IS NULL) AS no_category,
       count(t.id) FILTER (WHERE t.category_ai IS NOT NULL) AS ai_tagged,
       count(t.id) FILTER (WHERE t.cost_group IS NOT NULL) AS cost_grouped
FROM core.bank_accounts b LEFT JOIN core.transactions t ON t.bank_account_id = b.id
GROUP BY b.id ORDER BY b.created_at;"

echo "✓ Test environment ready — npm run dev:test → http://localhost:5174 (test@test.com / test1234)"

#!/bin/sh

# Fail fast if Postgres is unreachable so Coolify healthchecks are not blocked.
export PGCONNECT_TIMEOUT="${PGCONNECT_TIMEOUT:-10}"

# GET /api/health.revision reads GIT_COMMIT first. Fall back to Coolify/build-time SHA.
if [ -z "${GIT_COMMIT:-}" ]; then
  if [ -n "${SOURCE_COMMIT:-}" ]; then
    export GIT_COMMIT="$SOURCE_COMMIT"
  elif [ -n "${COOLIFY_HASH:-}" ]; then
    export GIT_COMMIT="$COOLIFY_HASH"
  elif [ -n "${NEXT_PUBLIC_GIT_SHA:-}" ]; then
    export GIT_COMMIT="$NEXT_PUBLIC_GIT_SHA"
  fi
fi

dburl="${DATABASE_URL:-${POSTGRES_URL:-${SUPABASE_DB_URL:-${DIRECT_URL:-}}}}"
# DDL (ALTER TABLE) needs the table owner. Live DATABASE_URL is often a
# non-owner PostgREST/app role — prefer an explicit owner URL when set.
ddlurl="${DATABASE_OWNER_URL:-${POSTGRES_ADMIN_URL:-${SUPABASE_DB_URL:-${DIRECT_URL:-$dburl}}}}"

# Same-session best-effort SET ROLE. Live Coolify: app `postgres` has
# rolsuper=f; public.transactions is owned by supabase_admin. SET ROLE
# failure must not abort — later INSERT/UPDATE as postgres still work.
psql_ddl() {
  stop="$1"
  shift
  {
    echo "SET ROLE supabase_admin;"
    if [ "$stop" = "1" ]; then
      echo "\\set ON_ERROR_STOP on"
    fi
    if [ "$1" = "-f" ]; then
      cat "$2"
    else
      echo "$2"
    fi
  } | psql "$ddlurl"
}

if [ -n "$dburl" ]; then
  echo "Applying pending database migrations..."
  if [ "$ddlurl" != "$dburl" ]; then
    echo "Using privileged DDL URL (DATABASE_OWNER_URL / SUPABASE_DB_URL) for ALTER TABLE; verifying columns on DATABASE_URL."
  else
    echo "No DATABASE_OWNER_URL — will SET ROLE supabase_admin when possible before DDL."
  fi
  if psql_ddl 1 -c "
CREATE TABLE IF NOT EXISTS schema_migrations (
  id text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
" ; then
    if psql "$ddlurl" -tAc "SELECT to_regclass('public.families')" 2>/dev/null | grep -q families; then
      psql "$ddlurl" -c "INSERT INTO schema_migrations (id) VALUES ('001_initial_schema.sql') ON CONFLICT DO NOTHING" >/dev/null 2>&1
    fi

    for file in /app/supabase/migrations/*.sql; do
      [ -f "$file" ] || continue
      name=$(basename "$file")
      applied=$(psql "$ddlurl" -tAc "SELECT 1 FROM schema_migrations WHERE id = '$name'" 2>/dev/null | tr -d ' ')
      if [ "$applied" = "1" ]; then
        echo "Skipping $name (already applied)"
        continue
      fi
      echo "Applying $name..."
      if psql_ddl 1 -f "$file"; then
        psql "$ddlurl" -c "INSERT INTO schema_migrations (id) VALUES ('$name')" >/dev/null
        echo "Applied $name"
      else
        echo "WARNING: Migration $name failed. If you see 'must be owner of table', run scripts/owner-add-transfer-columns.sql as supabase_admin (or SET ROLE supabase_admin)."
      fi
    done

    # Always repair paid_by/kind/transfer/scheduled — 002/003 may be marked
    # applied or aborted (auth.users FK / ALTER PUBLICATION) without the live schema.
    if [ -f /app/scripts/ensure-schema.sql ]; then
      echo "Ensuring schema repairs (scripts/ensure-schema.sql)..."
      if psql_ddl 0 -f /app/scripts/ensure-schema.sql; then
        echo "ensure-schema finished"
      else
        echo "WARNING: ensure-schema.sql reported errors. Need DATABASE_OWNER_URL as supabase_admin, or SET ROLE supabase_admin — app postgres is not table owner."
      fi
    fi

    # 010/012 are skipped once marked applied. Always ADD transfer_* as owner.
    echo "Ensuring transfer columns + PostgREST schema reload..."
    if [ -f /app/scripts/ensure-transfer-columns.sql ]; then
      if psql_ddl 0 -f /app/scripts/ensure-transfer-columns.sql; then
        echo "NOTIFY pgrst, 'reload schema' sent (DDL as supabase_admin when SET ROLE / owner URL is available)."
      else
        echo "WARNING: ensure-transfer-columns.sql failed. Run scripts/owner-add-transfer-columns.sql as supabase_admin (not app postgres)."
      fi
    else
      psql_ddl 0 -c "
ALTER TABLE public.transactions ADD COLUMN IF NOT EXISTS transfer_account_id uuid;
ALTER TABLE public.transactions ADD COLUMN IF NOT EXISTS transfer_id uuid;
CREATE INDEX IF NOT EXISTS idx_transactions_transfer ON public.transactions(transfer_id);
NOTIFY pgrst, 'reload schema';
"
      echo "NOTIFY pgrst, 'reload schema' sent (DDL as supabase_admin when SET ROLE / owner URL is available)."
    fi

    # 015 is skipped once marked applied, and ALTER fails when app postgres is not
    # the table owner. Always try the column + NOTIFY so a later owner fix is picked up.
    echo "Ensuring budget_categories.payment_account_id + PostgREST schema reload..."
    if [ -f /app/scripts/ensure-payment-account-column.sql ]; then
      if psql_ddl 0 -f /app/scripts/ensure-payment-account-column.sql; then
        echo "payment_account_id ensure finished (NOTIFY pgrst sent when the script reaches it)."
      else
        echo "WARNING: ensure-payment-account-column.sql failed. In the Supabase SQL editor, as supabase_admin, run scripts/ensure-payment-account-column.sql (or supabase/migrations/015_credit_card_payments.sql)."
      fi
    fi

    # 002/006/009/014 skipped once marked applied. Always ADD scheduled_id as owner.
    echo "Ensuring transactions.scheduled_id + PostgREST schema reload..."
    if [ -f /app/scripts/ensure-scheduled-id.sql ]; then
      if psql_ddl 0 -f /app/scripts/ensure-scheduled-id.sql; then
        echo "NOTIFY pgrst, 'reload schema' sent for scheduled_id (DDL as supabase_admin when SET ROLE / owner URL is available)."
      else
        echo "WARNING: ensure-scheduled-id.sql failed. Run scripts/owner-add-scheduled-id.sql as supabase_admin (not app postgres)."
      fi
    else
      psql_ddl 0 -c "
ALTER TABLE public.transactions ADD COLUMN IF NOT EXISTS scheduled_id uuid;
NOTIFY pgrst, 'reload schema';
"
      echo "NOTIFY pgrst, 'reload schema' sent for scheduled_id (DDL as supabase_admin when SET ROLE / owner URL is available)."
    fi

    for spec in \
      "transactions.transfer_account_id" \
      "transactions.transfer_id" \
      "transactions.scheduled_id" \
      "transactions.paid_by" \
      "budget_categories.kind" \
      "budget_categories.payment_account_id" \
      "accounts.on_budget" \
      "goals.priority"
    do
      table=${spec%%.*}
      col=${spec##*.}
      present=$(psql "$dburl" -tAc "SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='$table' AND column_name='$col'" 2>/dev/null | tr -d ' ')
      if [ "$present" != "1" ]; then
        if [ "$spec" = "budget_categories.payment_account_id" ]; then
          echo "WARNING: budget_categories.payment_account_id is still missing. App postgres cannot ALTER budget_categories (owner is supabase_admin). Run scripts/ensure-payment-account-column.sql in the Supabase SQL editor. Assigning to „Płatność” still works without the column."
        else
          echo "WARNING: $spec is still missing. App postgres is not owner (supabase_admin is). Run scripts/owner-add-transfer-columns.sql / owner-add-scheduled-id.sql as supabase_admin, or set DATABASE_OWNER_URL."
        fi
      fi
    done

    scheduled=$(psql "$dburl" -tAc "SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='scheduled_transactions'" 2>/dev/null | tr -d ' ')
    if [ "$scheduled" != "1" ]; then
      echo "WARNING: public.scheduled_transactions is still missing. DATABASE_URL may point at the wrong database."
    fi

    occurrences=$(psql "$dburl" -tAc "SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='scheduled_occurrences'" 2>/dev/null | tr -d ' ')
    if [ "$occurrences" != "1" ]; then
      echo "WARNING: public.scheduled_occurrences is still missing. Redeploy so 013_scheduled_occurrences.sql / ensure-schema can create it (new table, migrating role is owner)."
    fi

    onbudget=$(psql "$dburl" -tAc "SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='accounts' AND column_name='on_budget'" 2>/dev/null | tr -d ' ')
    if [ "$onbudget" != "1" ]; then
      echo "WARNING: accounts.on_budget is still missing. DATABASE_URL may point at the wrong database."
    fi
  else
    echo "WARNING: Could not connect to database. Check DATABASE_URL / POSTGRES_URL."
  fi
else
  echo "WARNING: DATABASE_URL not set, skipping migration. Budget/cashflow need transfer columns and scheduled_transactions on the PostgREST database."
fi

# Automatyczna synchronizacja Lidl Plus: pętla w tle woła tryb cron endpointu
# POST /api/integrations/lidl/sync z Bearer SETUP_SECRET. Wyłączenie: LIDL_SYNC_DISABLED=1.
if [ -n "${SETUP_SECRET:-}" ] && [ "${LIDL_SYNC_DISABLED:-0}" != "1" ]; then
  lidl_hours="${LIDL_SYNC_INTERVAL_HOURS:-6}"
  echo "Starting Lidl Plus auto-sync loop (every ${lidl_hours}h)..."
  (
    # Daj serwerowi czas na start, zanim pójdzie pierwsze wywołanie.
    sleep 120
    while :; do
      node -e '
const port = process.env.PORT || 3000;
fetch(`http://127.0.0.1:${port}/api/integrations/lidl/sync`, {
  method: "POST",
  headers: { authorization: `Bearer ${process.env.SETUP_SECRET}` },
})
  .then(async (res) => {
    const text = await res.text();
    console.log(`[lidl-sync] HTTP ${res.status} ${text.slice(0, 500)}`);
  })
  .catch((err) => console.error(`[lidl-sync] ${err.message}`));
' || true
      sleep $(( lidl_hours * 3600 ))
    done
  ) &
else
  echo "Lidl Plus auto-sync loop disabled (SETUP_SECRET unset or LIDL_SYNC_DISABLED=1)."
fi

# Automatyczna synchronizacja banku (Enable Banking): pętla w tle woła tryb cron
# POST /api/integrations/enablebanking/sync z Bearer SETUP_SECRET o stałych
# godzinach zegarowych. Bank (PSD2) dopuszcza 4 pobrania w tle na dobę na konto,
# więc domyślnie 4 sloty i żadnego biegu przy starcie kontenera (deploy nie zjada limitu).
# Wyłączenie: BANK_SYNC_DISABLED=1. Godziny: BANK_SYNC_HOURS (domyślnie "0 6 12 18"),
# strefa: BANK_SYNC_TZ (domyślnie Europe/Warsaw).
if [ -n "${SETUP_SECRET:-}" ] && [ "${BANK_SYNC_DISABLED:-0}" != "1" ]; then
  export BANK_SYNC_HOURS="${BANK_SYNC_HOURS:-0 6 12 18}"
  export BANK_SYNC_TZ="${BANK_SYNC_TZ:-Europe/Warsaw}"
  echo "Starting bank (Enable Banking) auto-sync loop (at hours: ${BANK_SYNC_HOURS}, ${BANK_SYNC_TZ})..."
  (
    while :; do
      # Sekundy do najbliższego slotu w strefie BANK_SYNC_TZ (+5 s zapasu).
      wait_s=$(node -e '
const slots = (process.env.BANK_SYNC_HOURS || "")
  .split(/[\s,]+/)
  .filter(Boolean)
  .map(Number)
  .filter((h) => Number.isInteger(h) && h >= 0 && h <= 23);
if (slots.length === 0) slots.push(0, 6, 12, 18);
let parts;
try {
  parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: process.env.BANK_SYNC_TZ, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date());
} catch {
  parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date());
}
const get = (type) => Number(parts.find((p) => p.type === type).value);
const now = get("hour") * 3600 + get("minute") * 60 + get("second");
const waits = slots.map((h) => (h * 3600 - now + 86400) % 86400).map((w) => (w === 0 ? 86400 : w));
console.log(Math.min(...waits) + 5);
' 2>/dev/null)
      case "$wait_s" in
        ''|*[!0-9]*) wait_s=3600 ;;
      esac
      sleep "$wait_s"
      node -e '
const port = process.env.PORT || 3000;
fetch(`http://127.0.0.1:${port}/api/integrations/enablebanking/sync`, {
  method: "POST",
  headers: { authorization: `Bearer ${process.env.SETUP_SECRET}` },
})
  .then(async (res) => {
    const text = await res.text();
    console.log(`[bank-sync] HTTP ${res.status} ${text.slice(0, 500)}`);
  })
  .catch((err) => console.error(`[bank-sync] ${err.message}`));
' || true
    done
  ) &
else
  echo "Bank auto-sync loop disabled (SETUP_SECRET unset or BANK_SYNC_DISABLED=1)."
fi

# Bind then open a pg client in this Node process before Coolify routes users.
# A TCP-only healthcheck would otherwise send the first /api/cashflow at a cold pool.
node server.js &
pid=$!
trap 'kill $pid 2>/dev/null; wait $pid' INT TERM
node ./wait-for-sql-pool.cjs
wait $pid

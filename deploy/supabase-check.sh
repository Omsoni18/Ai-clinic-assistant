#!/bin/sh
# Does this branch's database work on Supabase? Run on an empty supabase/postgres database, in two steps:
#   sh deploy/supabase-check.sh before <folder>   <folder> is main: its migrations plus the demo data
#   sh deploy/supabase-check.sh after             this branch: its migrations on top, then the checks below
# Needs psql, installed packages, and DATABASE_OWNER_URL for the "postgres" user, which on Supabase
# is not a superuser. It loads demo data, so never point it at a real database.
set -eu
STEP="${1:?before or after}"
: "${DATABASE_OWNER_URL:?}"
ROOT=$(cd "$(dirname "$0")/.." && pwd)
COUNTS=/tmp/supabase-check-counts
OPEN=/tmp/supabase-check-open
export MIGRATION_DATABASE_URL="$DATABASE_OWNER_URL" DATABASE_URL="$DATABASE_OWNER_URL"
export APP_DB_PASSWORD="${APP_DB_PASSWORD:-supabase-check-only}"
sql() { psql "$DATABASE_OWNER_URL" -v ON_ERROR_STOP=1 -At -c "$1"; }
tables() { sql "SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY 1"; }

# Tables with a clinic column that no row-level security policy guards.
open_tables() {
  sql "SELECT DISTINCT c.relname FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname IN ('clinicId', 'clinic_id')
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND NOT c.relrowsecurity ORDER BY 1"
}

if [ "$STEP" = before ]; then
  cd "${2:?folder with a checkout of main}/apps/api"
  node "$ROOT/deploy/render/prepare-db.cjs" role >/dev/null
  npx prisma migrate deploy
  node_modules/.bin/ts-node --transpile-only prisma/seed.ts
  for t in $(tables); do echo "$t $(sql "SELECT count(*) FROM public.\"$t\"")"; done > "$COUNTS"
  open_tables > "$OPEN"
  exit 0
fi
cd "$ROOT/apps/api"

# The same three steps as a start on Render.
node "$ROOT/deploy/render/prepare-db.cjs" role >/dev/null
npx prisma migrate deploy
node "$ROOT/deploy/render/prepare-db.cjs" lockdown
npx prisma migrate status

fail=0
none() { # none <what is wrong> <query that must return nothing>
  found=$(sql "$2")
  if [ -n "$found" ]; then echo "FAILED: $1:"; echo "$found"; fail=1; else echo "ok: no $1"; fi
}
none "tables open to Supabase's public web API" "
  SELECT c.relname || ' (' || r.rolname || ')' FROM pg_class c, pg_roles r
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v', 'm', 'p')
    AND r.rolname IN ('anon', 'authenticated')
    AND has_table_privilege(r.oid, c.oid, 'SELECT, INSERT, UPDATE, DELETE')"
none "way for the app's own role to get around row-level security" "
  SELECT rolname FROM pg_roles WHERE rolname = 'clinic_app' AND (rolsuper OR rolbypassrls)
  UNION ALL SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tableowner = 'clinic_app'"

# Main has a few on purpose: sign-in and platform tables, read before the clinic is known.
open=$(open_tables)
new=$(echo "$open" | grep -vxF -f "$OPEN" || true)
if [ -n "$new" ]; then echo "FAILED: new tables with a clinic column but no row-level security:"; echo "$new"; fail=1
else echo "ok: no new clinic table without row-level security"; fi

# Rows that were there before the upgrade. A migration may remove some on purpose, so this only warns.
now=$(tables)
while read -r t n; do
  if echo "$now" | grep -qx "$t"; then m=$(sql "SELECT count(*) FROM public.\"$t\""); else m=0; fi
  if [ "$m" -lt "$n" ]; then echo "::warning::This upgrade takes $t from $n to $m rows. Check that this is meant."; fi
done < "$COUNTS"
echo "Compared $(wc -l < "$COUNTS") tables holding $(awk '{s+=$2} END {print s}' "$COUNTS") rows before the upgrade."
exit $fail

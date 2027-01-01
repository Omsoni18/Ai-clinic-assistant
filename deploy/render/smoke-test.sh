#!/bin/sh
# Starts the Render image against an empty Supabase database and checks that the site answers.
#   sh deploy/render/smoke-test.sh <image>
set -eu
IMAGE="${1:?image name}"
# Supabase's own Postgres, so its roles and limits apply here as they do on the live database.
DB_IMAGE="${DB_IMAGE:-supabase/postgres:17.6.1.178}"
NET="clinic-smoke-$$"
hex() { node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"; }
cleanup() { docker rm -f "$NET-app" "$NET-db" >/dev/null 2>&1 || true; docker network rm "$NET" >/dev/null 2>&1 || true; }
trap cleanup EXIT INT TERM

docker network create "$NET" >/dev/null
docker run -d --name "$NET-db" --network "$NET" -e POSTGRES_PASSWORD=smoke "$DB_IMAGE" >/dev/null
for _ in $(seq 1 60); do docker exec "$NET-db" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break; sleep 1; done
docker run -d --name "$NET-app" --network "$NET" -p 127.0.0.1::10000 \
  -e PORT=10000 -e DATABASE_OWNER_URL="postgresql://postgres:smoke@$NET-db:5432/postgres" \
  -e APP_DB_PASSWORD="$(hex)" -e JWT_SECRET="$(hex)" -e DATA_ENCRYPTION_KEY="$(hex)" -e BACKUP_ENCRYPTION_KEY="$(hex)" \
  -e ACCESS_CODE_PEPPER="$(hex)" "$IMAGE" >/dev/null
URL="http://$(docker port "$NET-app" 10000/tcp | head -1)"

for _ in $(seq 1 480); do
  if curl -fsS -m 5 "$URL/api/health" 2>/dev/null | grep -q '"ok":true'; then
    curl -fsS -m 20 -o /dev/null "$URL/login"
    # The backup tools match the database, and a backup made here can be read back.
    docker exec -w /app/apps/api -e MIGRATION_DATABASE_URL="postgresql://postgres:smoke@$NET-db:5432/postgres" "$NET-app" \
      sh -c 'node dist/src/backup/cli.js backup && node dist/src/backup/cli.js verify'
    # The web app must not take requests before the API is ready.
    if docker logs "$NET-app" 2>&1 | grep -q ECONNREFUSED; then echo "The web app started before the API was ready." >&2; exit 1; fi
    # A restart must not set the same database password again: Supabase's pooler would refuse the next sign-in.
    stored() { docker exec -e PGPASSWORD=smoke "$NET-db" psql -h 127.0.0.1 -U supabase_admin -d postgres -tAc "SELECT rolpassword FROM pg_authid WHERE rolname = 'clinic_app'"; }
    BEFORE=$(stored)
    docker exec "$NET-app" node /app/deploy/render/prepare-db.cjs role >/dev/null
    if [ -z "$BEFORE" ] || [ "$(stored)" != "$BEFORE" ]; then echo "A restart changed the stored database password." >&2; exit 1; fi
    echo "Image starts and answers."
    exit 0
  fi
  sleep 0.25
done
echo "The site did not answer. Log:" >&2
docker logs "$NET-app" 2>&1 | tail -60 >&2
exit 1

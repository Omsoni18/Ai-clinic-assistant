#!/bin/sh
# Starts the Render image against an empty Postgres and checks that the site answers.
#   sh deploy/render/smoke-test.sh <image>
set -eu
IMAGE="${1:?image name}"
NET="clinic-smoke-$$"
hex() { node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"; }
cleanup() { docker rm -f "$NET-app" "$NET-db" >/dev/null 2>&1 || true; docker network rm "$NET" >/dev/null 2>&1 || true; }
trap cleanup EXIT INT TERM

docker network create "$NET" >/dev/null
docker run -d --name "$NET-db" --network "$NET" -e POSTGRES_PASSWORD=smoke postgres:17 >/dev/null
for _ in $(seq 1 30); do docker exec "$NET-db" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break; sleep 1; done
docker run -d --name "$NET-app" --network "$NET" -p 127.0.0.1::10000 \
  -e PORT=10000 -e DATABASE_OWNER_URL="postgresql://postgres:smoke@$NET-db:5432/postgres" \
  -e APP_DB_PASSWORD="$(hex)" -e JWT_SECRET="$(hex)" -e DATA_ENCRYPTION_KEY="$(hex)" -e BACKUP_ENCRYPTION_KEY="$(hex)" \
  -e ACCESS_CODE_PEPPER="$(hex)" "$IMAGE" >/dev/null
URL="http://$(docker port "$NET-app" 10000/tcp | head -1)"

for _ in $(seq 1 60); do
  if curl -fsS -m 5 "$URL/api/health" 2>/dev/null | grep -q '"ok":true'; then
    curl -fsS -m 20 -o /dev/null "$URL/login"
    # The backup tools match the database, and a backup made here can be read back.
    docker exec -w /app/apps/api -e MIGRATION_DATABASE_URL="postgresql://postgres:smoke@$NET-db:5432/postgres" "$NET-app" \
      sh -c 'node dist/src/backup/cli.js backup && node dist/src/backup/cli.js verify'
    echo "Image starts and answers."
    exit 0
  fi
  sleep 2
done
echo "The site did not answer. Log:" >&2
docker logs "$NET-app" 2>&1 | tail -60 >&2
exit 1

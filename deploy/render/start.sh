#!/bin/sh
# Container start on Render: prepare the database, then run the API (port 4000, private)
# and the web app (port $PORT, public) side by side. If either stops, the container stops
# and Render restarts it.
set -eu
cd /app/apps/api

# Render gives the service's public address in RENDER_EXTERNAL_URL; Fly.io gives the app's name.
FLY_URL="${FLY_APP_NAME:+https://$FLY_APP_NAME.fly.dev}"
SITE="${SITE_URL:-${RENDER_EXTERNAL_URL:-${FLY_URL:-http://localhost:${PORT:-10000}}}}"
export PUBLIC_BASE_URL="${PUBLIC_BASE_URL:-$SITE}"
export API_PUBLIC_URL="${API_PUBLIC_URL:-$SITE/api}"
export WEB_ORIGIN="${WEB_ORIGIN:-$SITE}"
mkdir -p "${STORAGE_DIR:-./storage}" "${BACKUP_DIR:-./backups}"

# Creates the restricted clinic_app role, runs migrations, loads demo data if asked,
# and prints the connection string the API should use.
export MIGRATION_DATABASE_URL="$DATABASE_OWNER_URL"
APP_URL=$(node /app/deploy/render/prepare-db.cjs role)
npx prisma migrate deploy
node /app/deploy/render/prepare-db.cjs lockdown
if [ "${DEMO_MODE:-false}" = "true" ]; then
  node_modules/.bin/ts-node --transpile-only prisma/seed.ts
fi

# Real mode needs an SMS provider, or nobody but the passcode admin can sign in. Say so in the log.
if [ "${DEMO_MODE:-false}" != "true" ] && [ "${SMS_PROVIDER:-none}" != "msg91" ] && [ -z "${EMAIL_PROVIDER:-}" ]; then
  if [ -n "${GOOGLE_CLIENT_ID:-}" ]; then
    echo "[security] Only Google sign-in is set. Add EMAIL_PROVIDER too: changing an email and other re-checks need a code." >&2
  else
    echo "[security] Neither SMS (SMS_PROVIDER=msg91) nor email (EMAIL_PROVIDER) is set: sign-in codes cannot be sent," >&2
    echo "[security] so staff and patients cannot sign in. See docs/RENDER.md, \"Sign-in codes\"." >&2
  fi
fi

WEB_PORT="${PORT:-10000}"
(
  export DATABASE_URL="$APP_URL" PORT=4000
  # Demo mode shows sign-in codes on screen, which the API allows only outside production.
  if [ "${DEMO_MODE:-false}" = "true" ]; then export NODE_ENV=development OTP_DEV_MODE=true; fi
  exec node dist/src/main.js
) &
# The web app opens the public port, so it starts only once the API answers. Otherwise the first
# requests, such as Render's health check, fail and log ECONNREFUSED. If the API stops, stop waiting.
until curl -fs -m 5 -o /dev/null http://127.0.0.1:4000/health; do
  kill -0 $! 2>/dev/null || { echo "The API stopped before it was ready." >&2; exit 1; }
  sleep 0.5
done
api=$!
(cd /app/apps/web && PORT="$WEB_PORT" exec node server.mjs) &
web=$!

# Render stops a server with TERM (on every update, and when it scales down). Pass it on and wait,
# so requests and jobs being worked on can finish.
stop() {
  trap - TERM INT
  kill -TERM "$api" "$web" 2>/dev/null || true
  wait "$web" 2>/dev/null || true
  wait "$api" 2>/dev/null || true
  exit 0
}
trap stop TERM INT

# Stop both when either exits.
while kill -0 "$api" 2>/dev/null && kill -0 "$web" 2>/dev/null; do
  sleep 5 &
  wait $! || true
done
kill "$api" "$web" 2>/dev/null || true
exit 1

#!/usr/bin/env bash
# Runs once when the codespace is created: installs packages, writes env files,
# sets up the database with demo data and builds the web app.
set -euo pipefail
cd "$(dirname "$0")/.."

sudo npm install -g pnpm@10 >/dev/null

if [ ! -f apps/api/.env ]; then
  cp apps/api/.env.example apps/api/.env
  secret=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
  sed -i "s/^JWT_SECRET=.*/JWT_SECRET=\"$secret\"/" apps/api/.env
  dek=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
  sed -i "s/^DATA_ENCRYPTION_KEY=.*/DATA_ENCRYPTION_KEY=\"$dek\"/" apps/api/.env
  # ANTHROPIC_API_KEY comes from the Codespaces secret (environment variables win over .env).
  if [ -n "${CODESPACE_NAME:-}" ]; then
    web="https://${CODESPACE_NAME}-3000.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}"
    api="https://${CODESPACE_NAME}-4000.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}"
    sed -i "s|^PUBLIC_BASE_URL=.*|PUBLIC_BASE_URL=\"$web\"|; s|^API_PUBLIC_URL=.*|API_PUBLIC_URL=\"$api\"|; s|^WEB_ORIGIN=.*|WEB_ORIGIN=\"$web\"|" apps/api/.env
  fi
fi
[ -f apps/web/.env.local ] || cp apps/web/.env.example apps/web/.env.local

pnpm install

echo "Waiting for the database..."
for i in $(seq 1 60); do
  node -e "require('net').connect(5432,'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))" && break
  sleep 2
done

(cd apps/api && pnpm db:deploy && pnpm db:seed)
pnpm --filter @clinic/web build

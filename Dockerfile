# syntax=docker/dockerfile:1.7
# One file, two images:
#   docker build --target api -t clinic-api .
#   docker build --target web -t clinic-web --build-arg API_INTERNAL_URL=http://api:4000 .
# See docs/DEPLOY.md.

# The full image (not -slim) already has OpenSSL, which Prisma's migration engine needs.
FROM node:22 AS base
RUN corepack enable
WORKDIR /app

FROM base AS build
# Where the web server forwards /api/*; Next.js fixes this at build time.
ARG API_INTERNAL_URL=http://api:4000
ENV API_INTERNAL_URL=$API_INTERNAL_URL NEXT_TELEMETRY_DISABLED=1
COPY . .
# An extra CA certificate can be passed as a build secret (for builds behind a TLS-inspecting proxy).
RUN --mount=type=secret,id=ca,required=false \
  if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
  # prisma generate reads the config, which needs some URL; nothing connects at build time.
  export DATABASE_URL=postgresql://build@localhost/none; \
  pnpm install --frozen-lockfile && pnpm -r build

FROM base AS api
ENV NODE_ENV=production
# pg_dump and pg_restore 16 for `pnpm backup` (same Debian release as node:22).
COPY --from=postgres:16-bookworm /usr/lib/postgresql/16/bin/pg_dump /usr/lib/postgresql/16/bin/pg_restore /usr/local/bin/
COPY --from=postgres:16-bookworm /usr/lib/x86_64-linux-gnu/libpq.so.5* /usr/local/lib/
RUN ldconfig && pg_dump --version
COPY --from=build --chown=node:node /app/node_modules /app/node_modules
COPY --from=build --chown=node:node /app/package.json /app/pnpm-workspace.yaml /app/
COPY --from=build --chown=node:node /app/apps/api /app/apps/api
WORKDIR /app/apps/api
RUN mkdir -p storage backups && chown node:node storage backups
USER node
EXPOSE 4000
# Migrations are a separate step: docker compose run --rm api npx prisma migrate deploy
CMD ["node", "dist/src/main.js"]

FROM base AS web
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
COPY --from=build --chown=node:node /app/node_modules /app/node_modules
COPY --from=build --chown=node:node /app/package.json /app/pnpm-workspace.yaml /app/
COPY --from=build --chown=node:node /app/apps/web /app/apps/web
WORKDIR /app/apps/web
USER node
EXPOSE 3000
CMD ["node_modules/.bin/next", "start", "-p", "3000"]

# syntax=docker/dockerfile:1.7
# One image with both the API and the web app, for hosts that run a single container
# per service, such as Render (see render.yaml at the repository root and docs/RENDER.md).
# The web app forwards /api/* to the API inside the same container.
FROM node:22
RUN corepack enable
WORKDIR /app
ENV API_INTERNAL_URL=http://127.0.0.1:4000 NEXT_TELEMETRY_DISABLED=1
COPY . .
# An extra CA certificate can be passed as a build secret (for builds behind a TLS-inspecting proxy).
# prisma generate reads the config, which needs some URL; nothing connects at build time.
RUN --mount=type=secret,id=ca,required=false \
  if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
  export DATABASE_URL=postgresql://build@localhost/none; \
  pnpm install --frozen-lockfile && pnpm -r build
# pg_dump and pg_restore for the daily backup. They must be at least as new as the database server
# (Supabase), and an older server is fine. Same Debian release as node:22; fails here if it ever differs.
COPY --from=postgres:18-bookworm /usr/lib/postgresql/18/bin/pg_dump /usr/lib/postgresql/18/bin/pg_restore /usr/local/bin/
COPY --from=postgres:18-bookworm /usr/lib/x86_64-linux-gnu/libpq.so.5* /usr/local/lib/
RUN ldconfig && pg_dump --version && pg_restore --version
ENV NODE_ENV=production
EXPOSE 10000
CMD ["sh", "deploy/render/start.sh"]

# Reliability

Backups are in `docs/BACKUP.md`, and releases and rollback in `docs/RENDER.md`, "Bad releases".

## Logs

In production the API writes one JSON object per line: `time`, `level`, `context`, `message`, and the
`requestId` of the request being handled. Each request gets one line:

```json
{"time":"…","level":"info","context":"Request","message":"request","requestId":"…","method":"GET","route":"/patients/:id","status":200,"ms":41}
```

The same id goes back to the browser as `X-Request-Id`. In Render's log viewer, search for the id, or for
`"status":500`.

**Patient data stays out.** Request lines hold the route pattern, never the address, search words, body,
user or IP. All text passes `src/observability/scrub.ts`, which removes phone numbers, emails, tokens and
values quoted in database and JSON errors. It cannot recognise names or free text, so log ids and
outcomes, never record contents.

## Speed (p95)

p95 is the time within which 95 of 100 requests are answered. **Platform admin → Reliability** shows it for
the last hour and day, with the slowest routes. Every ten minutes the API logs the figure, as a warning
when it is above `P95_TARGET_MS`. The figures are kept in memory: they restart with the server, and
each server counts its own.

## Tracing

OpenTelemetry is built in and off. Set `OTEL_EXPORTER_OTLP_ENDPOINT` (and `OTEL_EXPORTER_OTLP_HEADERS`
for the key) to send traces to any service that accepts OTLP over HTTP. There is a span per request,
per database transaction and per call to an outside service. Only the attributes listed in
`src/observability/tracing.ts` leave the server: method, route, status, the host called and error
type. No addresses, messages or queries.

## Time limits

| What | Limit |
|---|---|
| Any API answer | 120 s, then 503 (`REQUEST_TIMEOUT_MS`) |
| Browser waiting for a page's data / for a change | 60 s / 150 s |
| Database: connecting / one query / one transaction | 10 s / 10 s / 5 s |
| WhatsApp, Razorpay | 15 s |
| SMS, Google sign-in, email | 10 s (Gmail script 15 s) |
| Gemini, one attempt | 45 s |

## Tests

`.github/workflows/ci.yml` runs on every pull request and on `main`: the API tests against a real
Postgres, the web type check, translations and build, the migrations on Supabase's Postgres, and a trial start of the Render image, including a
backup and restore inside it.

The "Supabase database" check is the free stand-in for Supabase's own preview branches, which need the
Pro plan. It starts Supabase's Postgres, sets it up as `main` has it with the demo data, applies the pull
request's migrations as a start on Render does, and fails when a migration fails, when Supabase's public
web API could read a table, or when a new clinic table has no row-level security. It warns when an upgrade
removes rows. It does not give a preview site, and it does not test the hosted project's own settings or
its connection pooler.

CodeRabbit reviews a public repository with fewer than 10 stars only on request: comment
`@coderabbitai full review` on the pull request. The free allowance is about one review an hour for the
whole account.

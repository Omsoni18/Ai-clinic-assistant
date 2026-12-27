import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import helmet from 'helmet';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { env } from './config/env';
import { assertProductionSettings } from './config/production-check';
import { redis } from './cache/redis';
import { redisCounterStore, setCounterStore } from './common/rate-limit';
import { requestLimit } from './common/request-limit';
import { appLogger } from './observability/json-logger';
import { observeRequests } from './observability/request-observer';
import { startTracing, stopTracing } from './observability/tracing';

export async function createApp() {
  // A production server with example or missing secrets refuses to start (see production-check.ts).
  assertProductionSettings();
  startTracing();
  // rawBody is needed to check WhatsApp webhook signatures.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true, logger: appLogger() });
  configureApp(app);
  return app;
}

export function configureApp(app: NestExpressApplication) {
  // First, so it also times and logs requests that a later step refuses.
  app.use(observeRequests);
  // Standard security headers (CSP, HSTS, no sniffing, no framing, strict referrer).
  app.use(helmet());
  // Only the web app's own address may call the API from a browser, and never with cookies from
  // another site (the browser uses /api on the same site, so CORS is not needed for it at all).
  app.enableCors({ origin: env.webOrigin.split(',').map((o) => o.trim()).filter((o) => o && o !== '*'), credentials: false });
  // The user's real address (device list, audit log, rate limits) comes from trusted proxies only.
  app.set('trust proxy', env.trustProxy);
  // With Redis, the counts are shared by all servers and survive a restart.
  const shared = redis();
  setCounterStore(shared && redisCounterStore(shared));
  // A ceiling on requests per session (or per address before sign-in) for every endpoint.
  app.use(requestLimit);
  // JSON bodies up to 2 MB (simulator voice notes, base64). Files use multipart uploads instead.
  app.useBodyParser('json', { limit: '2mb' });
  app.enableShutdownHooks();
}

if (require.main === module) {
  createApp().then(async (app) => {
    const server = await app.listen(env.port);
    // Longer than the web server and proxies in front keep a connection, so the API never closes
    // one just as they reuse it (seen by users as a random failed request).
    server.keepAliveTimeout = 65_000;
    server.headersTimeout = 70_000;
    server.on('close', () => void stopTracing());
    appLogger().log(`API on :${env.port}`, 'Start');
  }).catch((e: Error) => {
    // The host sees the exit and keeps the previous release running.
    appLogger().error(e, 'Start');
    process.exit(1);
  });
}

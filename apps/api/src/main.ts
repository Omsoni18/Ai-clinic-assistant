import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import helmet from 'helmet';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { env } from './config/env';
import { assertProductionSettings } from './config/production-check';
import { requestLimit } from './common/request-limit';

export async function createApp() {
  // A production server with example or missing secrets refuses to start (see production-check.ts).
  assertProductionSettings();
  // rawBody is needed to check WhatsApp webhook signatures.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });
  configureApp(app);
  return app;
}

export function configureApp(app: NestExpressApplication) {
  // Standard security headers (CSP, HSTS, no sniffing, no framing, strict referrer).
  app.use(helmet());
  // Only the web app's own address may call the API from a browser, and never with cookies from
  // another site (the browser uses /api on the same site, so CORS is not needed for it at all).
  app.enableCors({ origin: env.webOrigin.split(',').map((o) => o.trim()).filter((o) => o && o !== '*'), credentials: false });
  // The user's real address (device list, audit log, rate limits) comes from trusted proxies only.
  app.set('trust proxy', env.trustProxy);
  // A ceiling on requests per session (or per address before sign-in) for every endpoint.
  app.use(requestLimit);
  // JSON bodies up to 2 MB (simulator voice notes, base64). Files use multipart uploads instead.
  app.useBodyParser('json', { limit: '2mb' });
  app.enableShutdownHooks();
}

if (require.main === module) {
  createApp().then((app) => app.listen(env.port)).then(() => console.log(`API on :${env.port}`));
}

import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import helmet from 'helmet';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { env } from './config/env';

export async function createApp() {
  // rawBody is needed to check WhatsApp webhook signatures.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });
  configureApp(app);
  return app;
}

export function configureApp(app: NestExpressApplication) {
  // Standard security headers (HSTS, no sniffing, no framing, strict referrer).
  app.use(helmet());
  app.enableCors({ origin: env.webOrigin.split(','), credentials: false });
  // The user's real address (device list, audit log) comes from trusted proxies only.
  app.set('trust proxy', env.trustProxy);
  // JSON bodies up to 2 MB (simulator voice notes, base64). Files use multipart uploads instead.
  app.useBodyParser('json', { limit: '2mb' });
  app.enableShutdownHooks();
}

if (require.main === module) {
  createApp().then((app) => app.listen(env.port)).then(() => console.log(`API on :${env.port}`));
}

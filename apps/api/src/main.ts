import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import helmet from 'helmet';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { env } from './config/env';

export async function createApp() {
  // rawBody is needed to check WhatsApp webhook signatures.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });
  // Standard security headers (HSTS, no sniffing, no framing, strict referrer).
  app.use(helmet());
  app.enableCors({ origin: env.webOrigin.split(','), credentials: false });
  app.set('trust proxy', 1);
  app.enableShutdownHooks();
  return app;
}

if (require.main === module) {
  createApp().then((app) => app.listen(env.port)).then(() => console.log(`API on :${env.port}`));
}

import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module.js';
import { configureApp } from './bootstrap.js';
import type { Env } from './common/config/env.schema.js';

// Entry point: env (incl. LLM keys) is validated by ConfigModule, read once at boot, before anything listens.
async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  configureApp(app);

  const config = app.get<ConfigService<Env, true>>(ConfigService);
  const logger = new Logger('Bootstrap');
  if (!config.get('ADMIN_KEY_HASH', { infer: true })) logger.warn('ADMIN_KEY_HASH is unset: admin API disabled');
  if (!config.get('SECRETS_ENCRYPTION_KEY', { infer: true })) logger.warn("SECRETS_ENCRYPTION_KEY is unset: 'db:' secrets disabled");

  const port = config.get('PORT', { infer: true });
  await app.listen(port);
  logger.log(`Vortex listening on http://localhost:${port}/v1`);
}

await bootstrap();

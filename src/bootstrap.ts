import type { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import type { Env } from './common/config/env.schema.js';
import { HttpExceptionFilter } from './common/filters/http-exception.filter.js';

/** Everything main.ts and the e2e tests must configure identically. */
export function configureApp(app: NestExpressApplication): void {
  const config = app.get<ConfigService<Env, true>>(ConfigService);
  app.setGlobalPrefix('v1');
  app.useBodyParser('json', { limit: config.get('JSON_BODY_LIMIT', { infer: true }) });
  app.useGlobalFilters(new HttpExceptionFilter());
  app.getHttpAdapter().getInstance().disable('x-powered-by');
  // No CORS on purpose: only product backends call Vortex, never browsers.
  app.enableShutdownHooks();
}

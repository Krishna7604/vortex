import { readFileSync } from 'node:fs';
import { Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { DRIZZLE } from '../database/constants/database.constants.js';
import type { Database } from '../database/types/database.types.js';
import { toolProviders } from '../database/schema.js';
import type { HealthReport } from './types/health.types.js';

// src/modules/health and dist/modules/health are both 3 levels below the repo root.
const VERSION = (
  JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version: string }
).version;

@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);

  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  async check(): Promise<HealthReport> {
    try {
      // Cheapest query-builder round trip: count on a table with a handful of rows.
      await this.db.$count(toolProviders);
    } catch (e) {
      this.logger.error(`db check failed: ${e instanceof Error ? e.message : String(e)}`);
      throw new ServiceUnavailableException({ code: 'DB_UNAVAILABLE', message: 'Database unreachable' });
    }
    return {
      status: 'ok',
      db: 'up',
      version: VERSION,
      uptimeSec: Math.round(process.uptime()),
    };
  }
}

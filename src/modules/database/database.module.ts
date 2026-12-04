import { Global, Inject, Injectable, Logger, Module, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.js';
import { DRIZZLE, PG_POOL, PG_POOL_MAX } from './constants/database.constants.js';
import type { Env } from '../../common/config/env.schema.js';

@Injectable()
class PoolShutdown implements OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}

// Global: any module can `@Inject(DRIZZLE)` without importing this module.
@Global()
@Module({
  providers: [
    {
      provide: PG_POOL,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): pg.Pool => {
        const pool = new pg.Pool({
          connectionString: config.get('DATABASE_URL', { infer: true }),
          max: PG_POOL_MAX,
        });
        // An idle client erroring (e.g. Postgres restart) must not crash the process.
        const logger = new Logger('PgPool');
        pool.on('error', (err) => logger.error(`idle client error: ${err.message}`));
        return pool;
      },
    },
    {
      provide: DRIZZLE,
      inject: [PG_POOL],
      // casing must match drizzle.config.ts, or queries and migrations disagree on column names.
      useFactory: (pool: pg.Pool) => drizzle({ client: pool, schema, casing: 'snake_case' }),
    },
    PoolShutdown,
  ],
  exports: [DRIZZLE],
})
export class DatabaseModule {}

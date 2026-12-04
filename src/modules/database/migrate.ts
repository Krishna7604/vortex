// Applies pending migrations from ./drizzle using the runtime dependency
// drizzle-orm (not drizzle-kit, which is a devDependency). Used by the
// production image before the API starts:  node dist/modules/database/migrate.js
// In development use `npm run db:migrate` (drizzle-kit) instead.
import { resolve } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { MIGRATIONS_FOLDER } from './constants/database.constants.js';

try {
  process.loadEnvFile();
} catch {
  // No .env file (e.g. in Docker, where env comes from the container): use process.env as is.
}

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: url, max: 1 });
try {
  await migrate(drizzle({ client: pool }), {
    migrationsFolder: resolve(process.cwd(), MIGRATIONS_FOLDER),
  });
  console.log('migrations applied');
} catch (e) {
  console.error(`migration failed: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}

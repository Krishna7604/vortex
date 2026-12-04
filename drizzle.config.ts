import { defineConfig } from 'drizzle-kit';

try {
  process.loadEnvFile();
} catch {
  // Fall back to the shell environment.
}

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/modules/database/schema.ts',
  out: './drizzle',
  // Must match the runtime client in database.module.ts.
  casing: 'snake_case',
  dbCredentials: { url: process.env.DATABASE_URL ?? '' },
  strict: true,
  verbose: true,
});

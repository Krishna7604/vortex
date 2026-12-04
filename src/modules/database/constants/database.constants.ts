/** DI token for the Drizzle client (typed as `Database`). */
export const DRIZZLE = Symbol('DRIZZLE');

/** DI token for the underlying node-postgres pool (closed on shutdown). */
export const PG_POOL = Symbol('PG_POOL');

/** Connections per process. Runs are I/O-bound on LLM calls, not on Postgres. */
export const PG_POOL_MAX = 10;

/** Migrations folder, relative to the process working directory (repo root or /app). */
export const MIGRATIONS_FOLDER = 'drizzle';

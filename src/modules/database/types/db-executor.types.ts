import type { Database } from './database.types.js';

/** The Drizzle client or an open transaction: repository methods accept either. */
export type DbExecutor = Database | Parameters<Parameters<Database['transaction']>[0]>[0];

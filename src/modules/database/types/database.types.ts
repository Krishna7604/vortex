import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '../schema.js';

/** The injected Drizzle client: `@Inject(DRIZZLE) private readonly db: Database`. */
export type Database = NodePgDatabase<typeof schema>;

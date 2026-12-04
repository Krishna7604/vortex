# database

- `schema.ts`: all tables, enums, check constraints and relations (see docs/database.md).
- `database.module.ts`: global module; `PG_POOL` (pg Pool) and `DRIZZLE` (typed client), pool closed on shutdown.
- `migrate.ts`: applies `drizzle/` migrations with drizzle-orm (used in Docker/production).
- `constants/`: DI tokens, pool size, migrations folder.
- `types/`: `Database` type for injection.

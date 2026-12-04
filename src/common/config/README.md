# config

- `env.schema.ts`: zod env schema (`.loose()`), `decodeKey` for `SECRETS_ENCRYPTION_KEY`, `validateEnv` (ConfigModule hook). Clients/keys are in the database, not env.
- `constants/`: defaults (port, body limit) and name/hash patterns.
- `__tests__/`: env parsing tests.

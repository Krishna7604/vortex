# Database

PostgreSQL 16 (docker, host port 5435) accessed with **Drizzle ORM** over `pg` (node-postgres).

## Files

| Path | What |
|---|---|
| `src/modules/database/schema.ts` | The whole schema (single file so drizzle-kit loads it without resolving ESM imports) |
| `drizzle.config.ts` | drizzle-kit config: schema path, `./drizzle` output, `casing: 'snake_case'`, `DATABASE_URL` from `.env` |
| `drizzle/` | Generated SQL migrations + snapshots. **Committed.** Never edit an applied one. |
| `src/modules/database/database.module.ts` | Runtime client (`DRIZZLE` token), same `casing` |
| `src/modules/database/migrate.ts` | Production migrator using `drizzle-orm` (drizzle-kit is a dev dependency) |

Naming: camelCase in TypeScript, snake_case in Postgres (`clientKey` → `client_key`).
The `casing` option must be the same in `drizzle.config.ts` and `database.module.ts`.

## Tables

| Table | Purpose |
|---|---|
| `clients` | Apps using Vortex; key = namespace (no `-`), status ACTIVE/SUSPENDED |
| `client_api_keys` | sha256 of each key, prefix, scopes (`run`/`manage`), expiry, revocation, last use |
| `secrets` | Client-owned secrets, AES-256-GCM (ciphertext/iv/tag), unique per (owner, name) |
| `tool_providers` | Services hosting tools: owner client (FK), `kind`, base URL, `secret_ref`, adapter `config` |
| `tools` | One operation each: path, description, args/result JSON Schemas, `scope` user/service |
| `agents` | Owner client (FK); `kind` (TASK/CHAT), prompt, output mode/schema, `delivery` (response/stream), `memory` (CHAT), fallback output, model, limits, `revision` |
| `agent_inputs` | Inputs mapped to an agent; `source` = USER / DEFAULT / SYSTEM / TOOL |
| `agent_tools` | On-demand tools the model may call (`expose_as` name, `max_calls`, `surface` jsonb: artifact `{ kind, idPath? }` or null) |
| `agent_calls` | Other agents the model may call (`child_agent_id`, `expose_as`, `max_calls`, `surface`); a called agent can't be deleted |
| `agent_revisions` | Append-only snapshot of an agent's full definition on each save |
| `agent_runs` | One row per run: client (FK), subject, status (incl. `CANCELLED`), tokens (incl. sub-runs), latency; `parent_run_id` + `depth` for sub-runs (agent calls). **No content.** |
| `agent_run_steps` | Per-step metadata (kind incl. `AGENT_CALL`, name, ok, code, ms, bytes). **No content.** |
| `sessions` | CHAT conversations: `uuid` id, client (FK, cascade), agent (FK, cascade), subject, plaintext `title`, `locked_at` (turn lock), `last_activity_at`, `expires_at` |
| `session_turns` | One user message → its answer: `seq` per session, `run_id` (the turn's run), status (run statuses), `fail_reason`, `expires_at` |
| `session_events` | The transcript, in order (`seq` per session): `type` (user/assistant message, tool/agent call and result, artifact, error, cancelled), `name`, `call_id`, `sub_run_id`, `status` in plaintext; **the content encrypted** (ciphertext/iv/tag, AAD `<sessionId>:<seq>`) |

Run tables hold **no content**; session tables are the one deliberate exception (decision D1, plans/stream-agents.md):
the transcript is stored, encrypted, with retention (`memory.retentionDays`) and purge APIs.

IDs are `bigint` identity columns (`GENERATED ALWAYS AS IDENTITY`), read as JS
`number` (safe up to 2^53). Timestamps are `timestamptz`.

## No raw SQL (decision 2026-11-20)

Code never contains hand-written SQL: queries use Drizzle's query builder and the
relational API (`db.query.*`, `eq`, `inArray`, `$count`, …); the schema uses Drizzle's
column/index/foreign-key builders. `src/common/__tests__/no-raw-sql.spec.ts` fails the
build if `sql\`…\``, `sql.raw`, `db.execute(` or raw `pool.query(` appears in `src/` or
`__tests__/`. The only SQL in the repo is the generated migrations in `drizzle/`.

Consequence: **no CHECK constraints**. Drizzle's `check()` only accepts SQL, and building
it from operators (`eq`, `or`) makes drizzle-kit 0.31 emit `$1` placeholders into the DDL,
which Postgres rejects (tested). Migration `0001_drop_check_constraints` removed the 12
checks from `0000_init`.

## Rules

The database enforces types, NOT NULL, UNIQUE, foreign keys and enums. Business rules
are enforced by the admin validators before any write:

| Rule | Enforced by |
|---|---|
| Client key pattern (no `-`), reserved names | `ClientsService` |
| Provider key in owner's namespace; kind has an adapter; base URL rules; `secret_ref` resolvable (`env:` admin only); owner immutable | `RegistryService` |
| Tool key starts with `<provider>.`; schemas valid; args `type: object`, no identity-like names; provider immutable | `RegistryService` |
| Agent key starts with `<owner>.`; JSON output needs a schema; fallback matches it; revision increments | `AgentsService` + `AgentValidatorService` |
| Input source fields: TOOL ⇔ tool + args mapping, SYSTEM ⇔ system key, DEFAULT ⇔ default value, only DEFAULT/TOOL overridable, max_chars > 0 | `AgentValidatorService` |
| On-demand tool `expose_as` format, `max_calls` > 0 | agent save validator (Phase 3) |
| Cross-table: agent may use the tool (`AccessPolicy`); no input dependency cycles; instructions reference only TRUSTED inputs | `AgentValidatorService` |

## Deletion behavior

Deleting an agent cascades to its inputs, on-demand tools and revisions, but is **blocked
if the agent has runs** (run history is kept). Disable agents (`enabled = false`) instead.
Deleting a session cascades to its turns and events; deleting a turn cascades to its events (the
retention purge deletes expired sessions and turns). Runs referenced by turns/events are kept
(`ON DELETE SET NULL` the other way). Deleting a client cascades to its keys, secrets and sessions, but is **blocked while it owns providers,
agents or runs** (no accidental data loss). Suspend clients instead.

## Changing columns that hold data: expand → backfill → contract

Migrations `0002` (add new tables/nullable columns), a one-off TypeScript backfill (query
builder), and `0003` (drop old columns, set NOT NULL) moved clients from env into the database
without losing rows or keys. Doing it in one migration would make drizzle-kit ask interactively
whether columns were renamed, and would fail on NOT NULL columns with existing rows. A fresh
database has no rows, so `0002` → `0003` apply directly. Use the same pattern for future
column changes on tables with data.

Adding a column with a default (e.g. `0004`: `agents.delivery DEFAULT 'response'`; `0005`: `agent_calls`, `agent_runs.parent_run_id`/`depth`) needs no backfill.
Revision snapshots are JSON written before the column existed, so `AgentsRepository.snapshot()` merges
`SNAPSHOT_FIELD_DEFAULTS` (agents constants: `delivery`, `agents`) under every stored snapshot: old revisions still compare
"unchanged" against the same definition sent today. Add an entry there with every new definition field.
A nested optional field can instead be left out of the normalized document when unset (e.g. a tool
mapping's `surface`, `0007`), which keeps old snapshots equal without a default entry.

## Workflow

```bash
# change schema.ts, then:
npm run db:generate -- --name <what_changed>   # writes drizzle/NNNN_<name>.sql
npm run db:migrate                              # apply locally
```

Production/Docker: `node dist/modules/database/migrate.js` runs automatically before the
API starts. Both paths record applied migrations in `drizzle.__drizzle_migrations`.

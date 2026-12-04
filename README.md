# Vortex

**One center for AI agents across any number of apps.** Each app (a *client*) gets its own
namespace and scoped API keys. It can run agents, expose its data as tools, or both, and it
manages its own providers, tools and secrets through a manifest. Vortex enforces the rules
centrally: access, validation, signing, secrets, limits, and no stored content.

**Status:** v1 + stream agents complete (2026-11-25): multi-client platform, registry, signed tool
calls, agents with inputs and model-chosen tools, runs (`POST /v1/runs`); streaming (SSE), agents
calling agents, CHAT agents with sessions and an encrypted full transcript, artifacts (results the app
renders as cards), and read APIs for a visual editor (definition schema, validate, graph). Live with
MailMole (all its AI features run on Vortex). Next: MailMole's mailbox chat. See [plans/](./plans/README.md);
an interactive walkthrough of everything built is in [docs/learn/](./docs/learn/index.html).

## Stack

NestJS 12 · Drizzle ORM + drizzle-kit (no raw SQL) · PostgreSQL 16 · node-postgres ·
zod (env + request validation) · Ajv (JSON Schema 2020-12) · LLMs: Bedrock, OpenAI-compatible ·
Vitest + SWC · TypeScript 6 (ESM, `nodenext`)

## Quick start

```bash
npm install
cp .env.example .env                 # then fill in values (see "Keys" below)
docker compose up -d postgres        # Postgres on localhost:5435
npm run db:migrate                   # apply drizzle/ migrations
npm run start:dev                    # http://localhost:3200/v1
curl localhost:3200/v1/health        # {"status":"ok","db":"up",...}
```

## Keys

- **Platform admin:** `npm run keys:generate` prints the admin key + `ADMIN_KEY_HASH` for `.env`.
- **Apps:** created through the API, never env:
  `PUT /v1/admin/clients/acme` then `POST /v1/admin/clients/acme/keys {"scopes":["run","manage"]}`
  (plaintext returned once). Call with `Authorization: Bearer <key>`.

## Endpoints

| Method | Path | Key | Purpose |
|---|---|---|---|
| GET | `/v1/health` | none | Liveness + database check |
| GET | `/v1/whoami` | any app key | `{ client, scopes, keyPrefix }` |
| GET | `/v1/catalog` | any app key | Tools/agents this app may use, with schemas |
| GET | `/v1/schema/agent-definition` | any app key | JSON Schema + rules + defaults of an agent definition (for editors) |
| PUT/GET | `/v1/registry/{providers,tools,secrets}…` | `manage` | Manage your own namespace |
| PUT/GET | `/v1/registry/agents…` | `manage` | Define your agents |
| POST | `/v1/registry/agents/:key/validate` | `manage` | Check a draft definition without saving |
| GET | `/v1/registry/graph[?agent=\|?tool=]` | `manage` | How your agents, inputs, tools and providers connect; what a change affects |
| PUT | `/v1/registry/apply[?plan=1]` | `manage` | Apply your `vortex.manifest.json` (providers, tools, agents) |
| POST | `/v1/runs` | `run` | Run one of your TASK agents (JSON, or SSE stream for `delivery: "stream"`) |
| GET | `/v1/runs/:id` | `run` | Run metadata + steps |
| POST/GET/DELETE | `/v1/sessions…` | `run` | CHAT agents: sessions, turns (`/messages`, JSON or SSE), transcript, chat view |
| … | `/v1/admin/…` | admin | Clients, keys, acting for any app, test calls |

Full reference and the onboarding flow: [docs/api.md](./docs/api.md).
Tool providers implement [docs/tool-contract.md](./docs/tool-contract.md).

## Commands

| Command | What it does |
|---|---|
| `npm run start:dev` | Dev server with watch |
| `npm run build` / `npm run start:prod` | Compile to `dist/` / run it |
| `npm test` | Unit tests (`**/__tests__/*.spec.ts`) |
| `npm run test:e2e` | e2e tests: boots the app against local Postgres |
| `npm run lint` / `npm run typecheck` | oxlint / tsc |
| `npm run db:generate -- --name <name>` | New migration from `schema.ts` changes |
| `npm run db:migrate` | Apply migrations (drizzle-kit, dev) |
| `npm run db:migrate:prod` | Apply migrations from `dist/` (drizzle-orm, no dev deps) |
| `npm run db:studio` | Browse the database |
| `docker compose --profile app up -d --build` | Run the API in Docker on :3200 (migrates on start) |
| `VORTEX_KEY=… ./scripts/set-secret.sh <name> < file` | Store a secret for your app (value via stdin) |
| `VORTEX_KEY=… ./scripts/apply-manifest.sh <manifest> [--plan]` | Apply an app's `vortex.manifest.json` |

## Ports (all local services)

| Service | Port |
|---|---|
| mailmole-backend / Postgres | 3123 / 5433 |
| exprof-backend / Postgres | 3124 / 5434 |
| **vortex / Postgres** | **3200 / 5435** |

## Docs

[docs/](./docs/README.md) describes the current system; [plans/](./plans/README.md)
holds the design and what's next.

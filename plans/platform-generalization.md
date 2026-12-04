# Platform generalization: Vortex as the one center for any app

**Status:** In Progress: first group (before Phase 2) DONE 2026-11-21; second group after Phase 2
**Started:** 2026-11-21
**Updated:** 2026-11-21
**Why:** user direction (2026-11-21): "don't think only for MailMole or ExProf; make it
common so I can use it in multiple places with one center point."
**Relationship:** runs as **Phase 1.5**, before Phase 2 of `agent-runtime-v1.md`, because
several changes alter tables that Phase 2 builds on (clients, runs, ownership).

---

## 1. The target picture

Vortex is **one control center** for AI agents across any number of apps. Every app can
be a **consumer** (runs agents), a **tool provider** (exposes its data as tools), or both.
Tools can also come from places that were never built for Vortex.

```
                 ┌──────────────────────────── VORTEX ─────────────────────────────┐
 any app ──────► │ CONTROL PLANE    clients · API keys + scopes · providers · tools │
 (API key)       │                  agents · grants · policies · catalog · audit    │
                 │ EXECUTION PLANE  POST /v1/runs → input resolver → agent runtime  │
                 │                  → LLM gateway (provider chain, budgets)         │
                 │                  ToolExecutor → adapter by provider kind:        │
                 │                     http │ builtin │ mcp │ rest │ agent          │
                 │ RECORDS          runs · steps · usage (metadata only)            │
                 └──────────┬────────────┬────────────┬────────────┬───────────────┘
                            ▼            ▼            ▼            ▼
                  app tool servers   MCP servers   existing REST   Vortex built-ins
                  (Vortex contract)  (any vendor)  APIs (as-is)    (time, http-get, …)
```

"One center point" means one registry, one runtime, one gateway, one place for keys,
budgets and audit. It does **not** mean one person editing everything: each app team
manages its own namespace with its own scoped key.

## 2. Audit: what in Vortex today assumes "two known apps"

| # | Today | Why it blocks a common hub | Change |
|---|---|---|---|
| G1 | Clients live in env (`CLIENT_KEYS`) | Onboarding app #3 needs a redeploy; keys can't expire or be revoked individually; no per-client settings | **Clients + API keys in the database**, managed through the admin API. Env keeps only the bootstrap admin key. |
| G2 | One global admin key does everything | Every app team needs the all-powerful key to register its own tools/agents | **Scoped keys**: `run` (execute) and `manage` (registry, **own namespace only**); platform admin stays separate |
| G3 | A tool may only be used by the client that owns its provider (`tool-executor.service.ts:63`) | No shared tools: a company-wide directory, a weather API, an internal calendar can't serve several apps | **Grants** (owner shares a provider/tool/agent with other clients) plus **platform-owned** shared providers. One `AccessPolicy.canUse()` decides. |
| G4 | Every provider must implement the Vortex HTTP contract | Third-party APIs, MCP servers and simple built-ins can't be tools | **Provider kinds** with adapters: `http` (today), `builtin`, `mcp`, `rest`, `agent`. The executor's guarantees stay identical; only the transport differs. |
| G5 | Provider secret = an env var name | Every new provider needs a redeploy of Vortex | **`secret_ref`** with backends: `env:NAME` (today) and `db:` (AES-256-GCM encrypted in Postgres, key from env), set through the API |
| G6 | Subject is a bare string, implicitly "the provider's own user" | The moment tools are shared (G3), `user:42` from App A would be read as App B's user 42: **a data leak** | Tools declare **`scope: user | service`**. User-scoped tools across clients need an explicit **subject link** (A's user → B's user, created with the user's consent); otherwise `SUBJECT_UNLINKED`. Service-scoped tools get no user. |
| G7 | Each provider re-implements signature checks (MailMole's guard) | App #3 copies MailMole code | **`@vortex/provider-kit`**: a tiny package (verify signature, parse subject, contract responses, Express/Nest middleware) |
| G8 | Registration via ad-hoc scripts (`seed-mailmole-tools.sh`) | No single, reviewable source of truth per app | **Registry as code**: each app keeps a `vortex.manifest.json` (its providers, tools, agents); `PUT /v1/registry/apply` applies it idempotently (CI can run it) |
| G9 | Clients can't see what they may use | Integrators guess keys and schemas | **`GET /v1/catalog`**: agents and tools the calling key may use, with schemas |
| G10 | No per-client limits | One app can spend everyone's LLM budget or flood a provider | **Client policies**: rate limit, monthly token budget, allowed LLM providers, retention |

Already generic and kept: namespaced keys (`<client>.<name>`), opaque subjects, the
executor's checks (args/result schemas, timeout, retry, size cap, never throws), no
content in run records, the input/tool design of `agent-runtime-v1.md`.

## 3. Generalized model

### Identities and keys

| Principal | Created by | Can do |
|---|---|---|
| Platform admin (env `ADMIN_KEY_HASH`) | deploy | create clients, issue keys, platform-owned providers, grants across clients, policies |
| Client key, scope `manage` | platform admin | create/update providers, tools, agents **whose key starts with `<client>.`**; grant its own resources to others |
| Client key, scope `run` | platform admin or client `manage` key | `POST /v1/runs`, `GET /v1/catalog` |

Keys: random, shown once, stored as sha256, prefix kept for identification (`vx_live_ab12…`),
optional expiry, individually revocable, `last_used_at` tracked.

### Ownership and access (one function)

```
canUse(caller, resource) =
     resource.owner == caller
  OR resource.owner == PLATFORM and resource is public
  OR a grant exists: (resource or its provider) → caller
  AND resource.enabled AND provider.enabled
```

Used by: the executor (every call), the agent save validator (every mapping), the catalog.

### Subjects across apps (G6)

- `tools.scope = 'user'`: the provider answers for one end user (MailMole mail).
  - Caller is the owner: subject passes through unchanged (today's behavior).
  - Caller is another client: Vortex looks up `subject_links(caller, subject, owner)`.
    Found → sends the **owner's** subject. Missing → `SUBJECT_UNLINKED`, no call made.
- `tools.scope = 'service'`: no user data (weather, FX rates, a public directory).
  `X-Vortex-Subject` is not sent.
- The contract gains `X-Vortex-Caller` (the client that started the run) so providers can
  authorize and audit per caller. It's part of the signature, so this ships as contract **v2**,
  and providers accept v1 and v2 during migration.

### Provider kinds (G4)

| Kind | Calls | Auth | Example |
|---|---|---|---|
| `http` | Vortex tool contract (today) | HMAC (`secret_ref`) | MailMole, ExProf, any app using provider-kit |
| `builtin` | in-process function in Vortex | none | `vortex.time.now`, `vortex.http.get` (allowlisted hosts), `vortex.text.extract` |
| `mcp` | MCP server over streamable HTTP; tools discovered with `tools/list` and synced into `tools` | bearer / header (`secret_ref`) | any vendor's MCP server |
| `rest` | an existing REST API, per-tool request mapping (method, path template, query/body from args) | API key / bearer / OAuth client-credentials (`secret_ref`) | Jira, Slack, an internal service that won't add the Vortex contract |
| `agent` | another Vortex agent run as a tool (`parentRunId`) | internal | a "summarize" agent reused by many agents |

Executor = shared pipeline (access check → args validation → **adapter.invoke** → size cap →
result validation → record) + one adapter per kind. Retry policy per adapter (`http`/`rest`
only on 5xx/timeouts for read tools; never for writes).

## 4. Database changes

```
clients              (id, key unique slug, name, status ACTIVE|SUSPENDED, created_at)
client_api_keys      (id, client_id FK, prefix, hash unique, scopes[run|manage], expires_at,
                      revoked_at, last_used_at, created_at)
client_policies      (client_id PK FK, rate_limit_per_min, monthly_token_budget,
                      allowed_llm_providers[], retention_days)
tool_providers       + kind enum(http|builtin|mcp|rest|agent)
                     + owner_client_id FK NULL (NULL = platform)  (replaces client_key text)
                     + secret_ref text  ('env:TOOLS_SECRET_MAILMOLE' | 'db:<id>')  (replaces secret_env_var)
                     + config jsonb      (adapter settings: rest auth style, mcp url, …)
                     + is_public bool    (platform providers visible to all clients)
tools                + scope enum(user|service) default user
                     + request_mapping jsonb NULL  (rest kind only)
secrets              (id, owner_client_id FK NULL, name, ciphertext, iv, tag, created_at, rotated_at)
grants               (id, resource_type provider|tool|agent, resource_id, grantee_client_id FK,
                      created_by, created_at)  unique(resource_type, resource_id, grantee_client_id)
subject_links        (id, from_client_id, from_subject, to_client_id, to_subject, created_at,
                      revoked_at)  unique(from_client_id, from_subject, to_client_id)
agents               client_key text → owner_client_id FK
agent_runs           client_key text → client_id FK
audit_log            (id, actor, action, target, before jsonb, after jsonb, created_at)
```

All defined with Drizzle builders (no raw SQL). Only one provider row and two tool rows
exist today, so the migration is a cheap backfill: client `mailmole` and `exprof` rows from
`CLIENT_KEYS`, `owner_client_id` from `client_key`, `secret_ref = 'env:' || secret_env_var`
(done in TypeScript through the builder, not SQL).

## 5. APIs

```
Platform admin
  PUT  /v1/admin/clients/:key                     create/update client
  POST /v1/admin/clients/:key/keys {scopes}       issue key (plaintext returned once)
  DELETE /v1/admin/keys/:prefix                   revoke
  PUT  /v1/admin/clients/:key/policy              limits/budgets
  PUT  /v1/admin/grants                           share across clients
  PUT  /v1/admin/providers/:key                   platform-owned providers (owner = platform)

Client (manage scope, own namespace only)
  PUT  /v1/registry/providers/:key   PUT /v1/registry/tools/:key   PUT /v1/registry/agents/:key (Phase 2)
  PUT  /v1/registry/secrets/:name    (stored encrypted; never readable)
  PUT  /v1/registry/apply            whole manifest, idempotent; dry-run with ?plan=1
  PUT  /v1/registry/grants           share own resources

Client (run scope)
  GET  /v1/catalog                   what this key may use, with schemas
  POST /v1/runs                      (Phase 2)
```

Today's `/v1/admin/providers` and `/v1/admin/tools` become the shared registry service
behind both the admin and client routes, with ownership checks added.

## 6. Steps (Phase 1.5)

### Must happen before Phase 2 (they change tables Phase 2 depends on)
- [x] G1 `clients`, `client_api_keys`; client guard reads the DB (cached 30 s, revocation within that window); migrate `CLIENT_KEYS` entries; env `CLIENT_KEYS` removed.
- [x] G2 scopes `run` / `manage`; `/v1/registry/*` for own-namespace management; admin routes keep platform-wide powers.
- [x] G5 `secret_ref` (`env:` now, `db:` encrypted) + `secrets` table + `PUT /v1/registry/secrets/:name`.
- [x] Ownership as FKs (`owner_client_id`) on providers and agents, `client_id` on runs; one `AccessPolicy.canUse()` used by the executor.
- [x] G4 (structure only): `kind` column + `ToolAdapter` interface; move today's HTTP logic into `HttpToolAdapter`. No new adapters yet.
- [x] G6 (structure only): `tools.scope` column. Cross-client use stays blocked until subject links exist.
- [x] G9 `GET /v1/catalog`.
- [x] G8 `PUT /v1/registry/apply` + `vortex.manifest.json` format; replace `seed-mailmole-tools.sh` with MailMole's manifest.

### Can follow Phase 2 (additive)
- [ ] G7 `packages/provider-kit` (extract MailMole's verifier/guard/filter; MailMole switches to it).
- [ ] G3 + G6 together: grants, platform public providers, subject links + consent flow, contract v2 (`X-Vortex-Caller`).
- [ ] G4 adapters: `builtin` (time, allowlisted http-get), then `mcp`, then `rest`, then `agent`.
- [ ] G10 client policies: rate limits, token budgets, allowed LLM providers, retention job.
- [ ] Audit log for every registry/admin change.

## 6b. Outcome of the first group (2026-11-21)

- Built: clients + scoped keys in the DB (`run` / `manage`), `/v1/registry/*` self-service,
  `secrets` (AES-256-GCM, AAD-bound to owner + name), `secret_ref` (`db:` apps, `env:` admin),
  ownership FKs, `AccessPolicy`, `kind` + `ToolAdapter` (`http` only), `tools.scope`, `/v1/catalog`,
  manifest apply (validate all → diff → one transaction; never deletes), generic scripts.
- Migration done as **expand (0002) → TypeScript backfill → contract (0003)**: existing keys
  kept working (imported as `legacy-…` with run + manage), provider row kept.
- MailMole moved to the generic path: its signing secret is a `db:` secret set with its own key,
  its tools live in `mailmole-backend/vortex.manifest.json`; `TOOLS_SECRET_MAILMOLE` env removed.
  Real calls verified (thread 1147 ok, 151 `RESTRICTED`, exprof `TOOL_FORBIDDEN`, catalogs isolated).
- **Deviations from §3–§5:**
  - Client keys can't contain `-`, so a provider key's owner is unambiguous (part before the
    first `-`); otherwise client `mailmole-x` could claim provider keys of `mailmole`.
  - Platform-owned providers (owner NULL) deferred: owners are NOT NULL for now. They come with
    built-in tools / grants, likely as a reserved owner rather than NULL.
  - Clients can't issue their own keys yet (admin only).
  - `client_policies` and `audit_log` not created yet (second group).
- Tests: 59 unit + 44 e2e.

## 7. Decisions

1. **Grants and subject links ship together, never grants alone.** Sharing a user-scoped tool
   without identity mapping would let one app read another app's users' data.
2. **Scoped self-service, central enforcement.** Apps manage their own namespace; the rules
   (validation, access, budgets, no content storage) are enforced in one place, Vortex.
3. **Adapters change transport, never guarantees.** Every tool kind passes through the same
   access check, schema validation, size cap and recording.
4. **Registry as code.** Each app's manifest is the reviewable source of truth for what it
   registers; the API is how it's applied.
5. **Secrets never readable through any API**, only settable; `env:` stays for platform-level secrets.

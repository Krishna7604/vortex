# Architecture

Vortex is the **one center** for AI agents across any number of apps. An app (a **client**)
can be a consumer (runs agents), a tool provider (exposes its data as tools), or both.
Status: v1 complete (Phases 0–3): multi-client registry, signed tool calls, agents with inputs,
runs, and model-chosen tools. Next: `plans/platform-generalization.md` second group.

```
any app ──Bearer key──► Vortex :3200 /v1
  ├─ ClientAuthGuard     DB-backed API keys (cached 30 s), scopes run|manage, suspended → 403
  ├─ AdminAuthGuard      platform admin (env ADMIN_KEY_HASH)
  ├─ ZodValidationPipe   request bodies/params
  ├─ Controllers         health · identity · catalog · registry (apps) · admin
  ├─ RegistryService     ONE set of rules for providers/tools/agents, used by apps and the admin
  ├─ RuntimeService      POST /v1/runs: inputs → guard → prompt → LLM gateway → validated output
  ├─ SessionsService     CHAT agents: lock → memory → RuntimeService.runChat → encrypted transcript
  ├─ ToolExecutor        access → args → adapter (by provider kind) → retry → result
  │     └─ HttpToolAdapter ──HMAC-signed POST──► app tool server (docs/tool-contract.md)
  ├─ SecretsService      secret_ref: env:NAME (admin) | db:name (AES-256-GCM, per client)
  └─ HttpExceptionFilter { statusCode, error, message }
                    │
               Postgres :5435 (Drizzle, no raw SQL)
```

## Concepts

| Concept | What | Where |
|---|---|---|
| Client | An app using Vortex. Its key (`mailmole`, letters/digits, no `-`) is its **namespace** | `clients` |
| API key | `vx_<prefix>_<secret>`, sha256 stored, scopes `run` / `manage`, optional expiry, revocable | `client_api_keys` |
| Platform admin | Onboards clients, issues keys, acts for any client, may use `env:` secrets | env `ADMIN_KEY_HASH` |
| Tool provider | A service hosting tools. Key `<client>` or `<client>-<name>`; the owner is the part before the first `-`. Has a `kind` (adapter) | `tool_providers` |
| Tool | One callable operation: path, description, args/result JSON Schemas, `scope` (`user` / `service`) | `tools` |
| Secret | Client-owned value (e.g. tool-signing key), encrypted, set-only | `secrets` |
| Manifest | `vortex.manifest.json` in each app repo: its providers + tools + agents, applied idempotently | `PUT /v1/registry/apply` |
| Agent | A definition (description = what it can do, instructions, inputs, output contract, tools, agent calls, limits) run by the generic runtime | `agents` (+ `agent_inputs`, `agent_tools`, `agent_calls`, `agent_revisions`) |
| Agent call / sub-run | Another agent the model may call like a tool; it runs as its own run linked by `parent_run_id` | `agent_calls`, `agent_runs.parent_run_id` |
| Kind | `TASK` (inputs → one output, `POST /v1/runs`) or `CHAT` (a conversation in a session) | `agents.kind` |
| Session / turn | One end user's conversation with a CHAT agent; each message is a turn (one run); the whole transcript is stored encrypted | `sessions`, `session_turns`, `session_events` |
| Artifact | A successful call's validated result sent straight to the client to render (`surface { kind, idPath? }` on a tool/agent mapping); sessions keep kind + ids | `agent_tools.surface`, `agent_calls.surface`, `artifact` events |

## Modules

| Module | Responsibility |
|---|---|
| `ConfigModule` (global) | zod-validated env (`.loose()`: unknown vars pass through for `env:` secret refs). Read once at boot. |
| `DatabaseModule` (global) | `DRIZZLE` client, pool shutdown, production migrator. |
| `ClientsModule` (global) | Clients, API keys (issue/resolve/revoke, cache, throttled `last_used_at`), `ClientAuthGuard`, `@RequireScopes()`. |
| `SecretsModule` | `SecretsService`: parse/resolve `secret_ref`, AES-256-GCM with AAD = `ownerId:name` (a row copied to another owner won't decrypt). |
| `ToolsModule` | `ToolsRepository`, `SchemaValidatorService` (Ajv 2020-12), `AccessPolicy` (who may use which tool), `ToolExecutorService`, `HttpToolAdapter`. |
| `RegistryModule` | `RegistryService` (all provider/tool rules), `ManifestService` (validate-all → diff → one transaction), `CatalogService`, `ToolTestService`; routes `/v1/registry/*` (manage scope), `/v1/catalog` (any key). |
| `GatewayModule` | `LlmGatewayService`: providers bedrock, openai (+ `OPENAI_BASE_URL` for any OpenAI-compatible server), openrouter, zen; chain `LLM_PROVIDER` + `LLM_FALLBACK_PROVIDERS` or an agent-pinned provider; capability matrix (`jsonMode`, `tools`, `retention`); production allows only retention `none`. Never logs prompts/outputs. |
| `AgentsModule` | Agent definitions: `AgentValidatorService` (save-time rules 1–8 of the plan), revisions (`agent_revisions` snapshot per change; unchanged saves are no-ops). |
| `RuntimeModule` | `RuntimeService` (runs, CHAT turns via `runChat`, admin dry-runs), `POST /v1/runs`, `GET /v1/runs/:id`. |
| `SessionsModule` | `/v1/sessions*`: sessions, turns (lock, memory window, transcript recorder), encrypted transcript reads, deletion, hourly retention purge. |
| `AdminModule` | `/v1/admin/*`: clients, keys, secrets and manifests for any client, platform-wide registry (incl. agents), test calls, dry-runs. |
| `HealthModule`, `IdentityModule` | `/v1/health`, `/v1/whoami`, `/v1/admin/whoami`. |

## Access rules (enforced centrally)

- **Namespace:** a `manage` key can only create/read/update providers and tools whose
  provider key belongs to its client. Other clients' resources answer `404` (or `422 no provider`)
  exactly like missing ones. Writing outside the namespace: `403 NAMESPACE_FORBIDDEN`.
- **Ownership is immutable:** a provider can't change owner; a tool can't change provider.
- **Use:** `AccessPolicy.canUseTool(client, tool)`: owner only, for now. Sharing (grants +
  platform providers) will be added **only together with subject links**: a `user`-scoped
  tool must never receive another app's user id (`plans/platform-generalization.md` G3/G6).
- **Secrets:** apps reference only their own `db:` secrets; `env:` (Vortex's process env) is
  admin-only. No API returns a secret value; views show `secretAvailable: true|false`.

## Tool calls

`ToolExecutorService.call(toolKey, args, { clientId, clientKey, subject, runId?, deadline? })`:

1. Load tool + provider + owner. `TOOL_NOT_FOUND` / `TOOL_DISABLED` / `PROVIDER_DISABLED`.
2. `AccessPolicy` → `TOOL_FORBIDDEN`. No adapter for the provider kind → `KIND_UNSUPPORTED`.
3. Args vs `args_schema` → `ARGS_INVALID` (no call made).
4. `adapter.invoke(...)` with timeout `min(provider.timeout_ms, deadline − now)`; one retry
   after 200 ms on 5xx/timeout/network (same call id). The http adapter resolves the secret
   (`SECRET_MISSING`), signs, refuses redirects, reads ≤ 1 MB, passes provider 4xx codes through.
5. Result vs `result_schema` → `RESULT_INVALID`.
6. `{ ok: true, result, ms, bytes, attempts }` or `{ ok: false, code, origin, ... }`. Never throws.
   One log line per call; args and results are never logged.

Adding a provider kind = one `ToolAdapter` (`invoke()` only). Access, validation, retries,
size limits and logging stay the executor's and identical for every kind.

## Runs

`POST /v1/runs { agent, subject, inputs, context: { timezone } }` (key with `run` scope):

1. Agent must exist, be owned by the caller (else `404`, indistinguishable from missing) and be enabled.
2. Caller inputs checked: unknown → `400 INPUT_UNKNOWN`, non-overridable → `INPUT_NOT_ALLOWED`,
   missing required USER → `INPUT_MISSING`, schema → `INPUT_INVALID`. **No run row, no cost.**
3. Run row created (`RUNNING`). DEFAULT and SYSTEM (`now`, `timezone`) values filled.
4. TOOL inputs resolved in dependency order (independent ones in parallel) through the
   ToolExecutor (same access, signing, limits). A null dependency skips the tool. Required
   failure → `INPUT_UNRESOLVED` (`failReason: "<input>: <code>"`) with **zero LLM calls**.
5. Untrusted inputs shown to the model are capped (`maxChars`) and injection-scanned → `REFUSED`.
6. Prompt: system = preamble + instructions (only TRUSTED `{{input.x}}`) + output contract;
   user = `<data>{…}</data>` with every `exposeToModel` input.
7. Model loop. The gateway gets the agent's on-demand tools (`exposeAs` names, tool schemas); with
   tools, only tool-capable providers are used. If the model calls tools: each call is answered
   (unknown tool, non-object args, `CALL_LIMIT` per tool, `TOO_MANY_CALLS` per step, and executor
   errors come back as error results the model can react to); results are capped and injection-
   scanned (suspicious → withheld); the loop continues, at most `limits.maxSteps` tool rounds
   (else `max_steps`). A final answer has `<thinking>` blocks stripped and is validated (JSON
   Schema, or non-empty text ≤ `maxOutputChars`); invalid → error fed back, up to
   `limits.maxRetries`. `limits.maxTotalTokens` (optional) → `token_budget`.
   **Agent calls** are offered in the same list as tools (child description + generated Takes/Returns,
   child USER inputs as parameters). A call runs the child through `execute()` again as a **sub-run**
   (`parentRunId`, `depth + 1`, the parent's subject/deadline/signal, a `TokenBudget` chained to the
   parent's); the child's validated output (or an error) is the call's result. Depth ≤ 3, no cycles
   (save time; re-checked at run time).
8. `SUCCEEDED` with output, otherwise the agent's `fallbackOutput` with `FAILED` / `REFUSED` /
   `INPUT_UNRESOLVED` / `CANCELLED`. Deadline: `limits.timeoutMs` for the whole run.

**Streaming** (`delivery: "stream"`, request `Accept: text/event-stream`): the same steps, with a
`RunEmitter` (`SseEmitter`) attached. Step 7 uses `LlmGatewayService.completeStream()`: deltas pass
through a `ReasoningFilter` (hides `<thinking>` across chunk boundaries) and go out as `text.delta`;
a validation retry first sends `text.reset`, and so does a round that ends in tool/agent calls
(prose like "let me check" isn't the answer); calls emit `tool.*` / `agent.*` progress events. The gateway falls back to the next provider only before
the first byte; after it, a broken provider ends the run `FAILED stream_broken`. Providers without
streaming are emulated (one completion, one delta). The client closing the connection aborts an
`AbortController` whose signal reaches the gateway and the tool executor → `CANCELLED`. Event
format: `docs/api.md` § Streaming a run.

## Sessions (CHAT agents)

`POST /v1/sessions/:id/messages { content, inputs?, context? }` runs one **turn**:

```
find session (client's, not expired) → agent enabled? stream allowed?
  → lock (UPDATE … WHERE locked_at IS NULL OR stale: atomic; else 409 TURN_IN_PROGRESS)
  → memory window: earlier SUCCEEDED turns, decrypted, rebuilt as chat messages (incl. tool rounds)
  → new turn row + `user_message` event
  → RuntimeService.runChat: the run pipeline above, with
       prompt = system (chat preamble + instructions) + memory + new message (exposed inputs in <data>)
       every model round's calls → `tool_call` / `agent_call` events, then each `*_result` as it lands
       (agent results carry the child's output, status, usage and sub-run id)
       a surfaced result → `artifact` stream event (full validated data) + `artifact` event (kind + ids)
  → `assistant_message` (SUCCEEDED) or `error` / `cancelled` event; turn row finished (status, run id)
  → unlock + lastActivityAt/expiresAt → `turn.completed`
```

- **Encryption:** each event's payload is sealed with AES-256-GCM (`SECRETS_ENCRYPTION_KEY`, AAD
  `<sessionId>:<seq>`, `common/crypto/sealed-box.ts`, shared with client secrets). Type, name, ids and
  status stay plaintext for listing. A payload that can't be decrypted reads as `unreadable`.
- **Written as it happens:** each event is inserted before the runtime continues, so a crash mid-turn
  leaves the record; the next turn takes over the stale lock (after 3 min) and marks that turn
  `FAILED interrupted`. A transcript write that fails fails the turn (`internal_error`).
- **Only the top-level run records.** Sub-runs (agents the chat agent called) keep their internals
  in the run tree; the transcript has what each one **returned**.
- **Bad inputs** are refused before the run starts: the turn and its user message are removed, `400`.
- **Artifacts** (S4): a mapping with `surface` sends its successful, schema-validated result to the
  client too (`artifact` stream event; `artifacts` in JSON results). The model still gets the result
  (it writes the prose), and the transcript keeps the full result in `*_result` plus an `artifact`
  event with only `{ kind, ids }`; `/messages` attaches those refs to the turn's answer so a client
  can redraw cards from its own API. Only the top-level run surfaces. `idPath` is a `$`/`.field`/`[*]`
  path checked against the result schema at save time (`agents/definition/id-path.ts`).
- **Retention:** `memory.retentionDays` per agent; sessions expire after last activity, turns after
  they started; reads hide expired rows; `SessionPurgeService` deletes them hourly.

## Editors (S5)

A visual editor needs three things, all read-only and content-free: the **definition schema**
(`GET /v1/schema/agent-definition`: JSON Schema generated from the same zod schema that checks saves, plus
the cross-field rules as text, defaults and this Vortex's providers), a **dry validate**
(`POST …/agents/:key/validate`: the real validator, nothing written) and the **definition graph**
(`GET …/graph`: agents, inputs, tools, providers and typed edges built from the relation tables, with
warnings for references disabled after saving and a focus mode answering "what breaks if this changes").

Runs store **metadata only** (`agent_runs`, `agent_run_steps`: kind, name, ok, code, ms, bytes).
`POST /v1/admin/agents/:key/dry-run` (non-production) returns the same result plus a full trace
with content (resolved inputs, prompt, raw answers, provider errors) and persists nothing.

## Configuration

| Variable | Required | Notes |
|---|---|---|
| `DATABASE_URL` | yes | `postgres://` / `postgresql://` |
| `ADMIN_KEY_HASH` | for admin API | sha256 of the platform admin key (`npm run keys:generate`) |
| `SECRETS_ENCRYPTION_KEY` | for `db:` secrets and sessions (CHAT agents) | 32 bytes (64 hex / base64). **Changing it makes stored secrets and transcripts unreadable.** |
| `PORT` (3200), `NODE_ENV`, `JSON_BODY_LIMIT` (256kb) | no | |
| any `NAME` used as `env:NAME` | per provider | admin-registered platform secrets |
| `LLM_PROVIDER`, `LLM_FALLBACK_PROVIDERS` | for runs | chain, e.g. `bedrock` / `openai,zen` |
| `BEDROCK_API_KEY`, `BEDROCK_REGION`, `BEDROCK_MODEL` | bedrock | default model `amazon.nova-micro-v1:0` |
| `OPENAI_API_KEY`, `OPENAI_MODEL`, `OPENAI_BASE_URL` | openai / any OpenAI-compatible server | |
| `OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, `ZEN_API_KEY`, `ZEN_MODEL` | openrouter, zen | not allowed in production (retention) |

Env is read once at boot: changing it needs a restart. Empty values count as unset.
Clients and keys are **not** in env; they're created through the admin API.

## Runtime notes

- `src/bootstrap.ts#configureApp` is shared by `main.ts` and the e2e tests.
- Tests compile with SWC (`unplugin-swc`): Nest DI needs decorator metadata.
- No CORS: only app backends call Vortex.
- Docker: `docker compose --profile app up -d --build`; the container migrates, then starts, as user `node`.

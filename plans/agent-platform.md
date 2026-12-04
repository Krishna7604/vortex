# Agent Platform: one service that hosts every AI agent

**Status:** Reference. Placement decided 2026-11-20: **outside MailMole** (Option B). The v1 build plan is [agent-runtime-v1.md](./agent-runtime-v1.md).
**Started:** 2026-11-19
**Updated:** 2026-11-19
**Supersedes:** the in-process design in
`../mailmole/mailmole-backend/plans/ai-agent-orchestration.md` (its agent
model, contracts and guardrail design carry over; only *where it runs* changes)

## Goal

A standalone service, **agent-platform**, that is the single place where AI
agents are defined, versioned, run, traced and paid for. Product backends
(MailMole today, ExProf next, anything later) never call an LLM directly.
They call `POST /v1/runs` with an agent id and input, and get a typed result.

New AI use case in any product = add one agent folder in this repo (plus,
if it needs product data at runtime, one tool on the product's tool server),
then call it from the product through the SDK.

## Why outside MailMole

| Driver | Evidence |
|---|---|
| A second consumer is *likely*, not committed | ExProf gets merchants wrong with regex (`exprof-backend/plans/exprof-mailsync-accuracy.md`), **but that plan fixes it with rule-based bank templates and explicitly puts LLM fallback out of scope (line 248).** ExProf has no LLM code today. See Review finding R1. |
| LLM plumbing is duplicated across products otherwise | MailMole's `ai/` module (5 providers, fallback, usage ledger, injection guard) would be copied into ExProf. |
| One cost and safety boundary | One place for provider keys, budgets, rate limits, prompt-injection defense and audit trail, instead of one per product. |
| Independent scaling and deploys | Agent load (bursty LLM calls, long tool loops) shouldn't share a process with MailMole's sync cron and API. Prompt changes ship without redeploying products. |

## Non-goals (v1)

- No end-user-facing API. Browsers never talk to agent-platform; product
  backends do, and proxy streams to their own frontends.
- No product data stored here. Agents get product data either in the run
  input or through tool callbacks to the product. The platform owns runs,
  traces and usage, never mail or transactions.
- No user-authored or no-code agents. Definitions are code, reviewed and tested.
- No external agent framework (LangGraph, Mastra, etc.). The hard part (a
  multi-provider gateway with fallback and usage) already exists in MailMole
  and moves here.
- No autonomous side effects. Tools that write need user confirmation by default.

## System map

```
                    ┌─────────────────────── agent-platform (:3200, own Postgres + Redis) ──────────────────────┐
 mailmole-backend ──┤ REST  POST /v1/runs  (sync)                                                              │
  (SDK client)      │ SSE   POST /v1/runs?stream=1                                                             │
 exprof-backend  ───┤ Async POST /v1/runs {async:true} → BullMQ → result via webhook / Kafka topic             │
  (SDK client)      │                                                                                          │
                    │  Auth (client credentials) → Registry → Guardrails → Runner (task | loop) → Recorder     │
                    │                                                  │            │                          │
                    │                                   LLM Gateway ◄──┘            │ tool calls               │
                    │                  (openai, azure, openrouter, zen, bedrock;    │ (MCP client)             │
                    │                   fallback chain, per-tenant budgets)          │                          │
                    └────────────────────────────────────────────────────────────────┼──────────────────────────┘
                                                                                     ▼
                                         MCP tool servers owned by each product (data stays there)
                                         mailmole-backend /mcp : search_threads, get_thread,
                                                                create_category, propose_view_patch …
                                         exprof-backend  /mcp : find_merchant, list_categories …
```

## Responsibility split (the most important table in this plan)

| Concern | agent-platform | Product backend |
|---|---|---|
| Agent definitions (prompt, input/output schema, model policy, limits) | ✅ owns | ❌ |
| LLM provider keys, fallback chain, budgets, rate limits | ✅ | ❌ (keys removed from products) |
| Generic guardrails: input/output schema, injection scan, truncation, step and token budgets | ✅ | ❌ |
| **Domain guardrails** (MailMole restricted contacts, ExProf account ownership) | ❌ it can't know them | ✅ applied **before** calling, and inside its tools |
| Product data access | ❌ only through tools | ✅ tool server, always scoped to the delegated user |
| Run and step traces, usage ledger | ✅ | stores only the `runId` it got back |
| Fallback when the platform is down | SDK default | ✅ decides UX (hide AI chips, show "AI unavailable") |
| Confirming side effects | returns `pendingAction` | ✅ shows it, then calls `POST /v1/runs/:id/confirm` |

## Repo layout (pnpm workspace)

```
agent-platform/
├─ apps/
│  └─ api/                          # NestJS service
│     └─ src/modules/
│        ├─ gateway/                # LLM providers + fallback (moved from mailmole ai/)
│        ├─ registry/               # discovers @Agent() definitions at boot
│        ├─ runtime/                # task-runner, loop-runner, guardrails, budgets
│        ├─ tools/                  # MCP client pool, tool resolution per tenant
│        ├─ runs/                   # /v1/runs controller, async queue, webhooks
│        ├─ tenants/                # clients, credentials, quotas
│        └─ recorder/               # AgentRun / AgentStep / UsageLedger
├─ agents/                          # ⭐ THE ONE PLACE: every agent, by product namespace
│  ├─ mailmole/
│  │  ├─ thread-labeler/      (agent.ts, prompt.ts, evals/, __tests__/)
│  │  ├─ thread-summarizer/
│  │  ├─ reply-drafter/
│  │  ├─ daily-brief/
│  │  ├─ category-summarizer/
│  │  ├─ mailbox-assistant/   (loop, tools: mailmole.*)
│  │  └─ ui-mole/             (loop, tools: mailmole.propose_view_patch …)
│  ├─ exprof/
│  │  └─ txn-extractor/
│  └─ shared/                       # agents usable by any tenant (e.g. text-summarizer, translator)
├─ packages/
│  ├─ contracts/                    # zod input/output schema per agent → JSON Schema + TS types
│  └─ sdk/                          # typed client: run, stream, confirm, retries, fallback
└─ plans/, docs/
```

Agent ids are namespaced, e.g. `mailmole.thread-labeler`. A tenant may only
run its own namespace plus `shared.*` (enforced by the platform, not by convention).

## Core contracts

### Agent definition (lives in `agents/<ns>/<id>/agent.ts`)

```ts
export interface AgentDefinition<I, O> {
  id: `${string}.${string}`;          // 'mailmole.thread-labeler'
  version: number;                    // bump when prompt/output contract changes
  description: string;                // registry listing + router agents
  kind: 'task' | 'loop';
  input: ZodType<I>;                  // exported from packages/contracts
  output: ZodType<O>;
  instructions: (input: I) => string;
  tools?: ToolRef[];                  // loop agents: e.g. { server: 'mailmole', name: 'search_threads' }
  guardrails?: { injectionScan?: 'refuse' | 'warn'; maxInputChars?: number };
  model?: { temperature?: number; maxTokens?: number; providers?: ProviderName[]; tier?: 'cheap' | 'smart' };
  limits?: { maxSteps?: number; maxRetries?: number; timeoutMs?: number; maxTokens?: number };
  storeIO: 'none' | 'refs' | 'redacted';  // what the recorder may persist (default 'refs')
  fallbackOutput: O;                  // fail-closed value, also shipped to the SDK
}
```

### Run API

```
POST /v1/runs
  { agent: 'mailmole.thread-labeler', version?: 1, input: {...},
    subject: 'user:42',                  // opaque end-user id for usage attribution and tool delegation
    idempotencyKey?: '...', async?: false, stream?: false,
    context?: { traceparent } }
→ 200 { runId, status: 'SUCCEEDED'|'REFUSED'|'FAILED'|'NEEDS_CONFIRMATION'|'CACHED',
        output, pendingAction?, usage: { promptTokens, completionTokens, costMicros } }

POST /v1/runs/:id/confirm   { actionId, approved: true }   → resumes a loop run
GET  /v1/runs/:id           → run + step tree (debugging)
GET  /v1/agents             → registry listing (ids, versions, descriptions, schemas)
```

### SDK usage in a product

```ts
// mailmole-backend: AiLabelService becomes this
const res = await this.agents.run('mailmole.thread-labeler', { messages }, {
  subject: `user:${userId}`,
  timeoutMs: 15_000,
});                     // typed from packages/contracts; on platform outage returns fallbackOutput + status 'UNAVAILABLE'
```

### Tool protocol: MCP over streamable HTTP

Each product exposes an MCP server (`/mcp`) with its domain tools. The
platform is an MCP client. This is chosen over a custom tool API because the
contract (tool listing, JSON Schema args, structured results) is already
standardized, the official TS SDK exists for both sides, and third-party MCP
servers become usable tools for free.

Delegation: for each run the platform mints a **short-lived run token**
(JWT, ~5 min, claims `{ tenant, subject, runId, agent, tools: [...] }`,
signed by the platform, verified by the product with the platform's public
key). The product's tool server resolves `subject` to its own user and
scopes every query to that user. The model never supplies a user id.

## Two ways an agent gets product data

| Mode | Use when | Example |
|---|---|---|
| **Context-in**: the caller puts the data in `input` | Task agents. The product already has the data, and must apply domain guardrails first anyway. | thread-labeler: MailMole loads the thread, drops restricted-contact mail, sanitizes, sends `{ messages }` |
| **Tools**: the agent fetches what it needs | Loop/chat agents where the data needed depends on the conversation | mailbox-assistant calls `mailmole.search_threads` |

Default to context-in. It's cheaper (no callbacks), easier to test (pure
input → output), and keeps privacy checks in the product.

## Platform database (own Postgres)

```prisma
model Tenant        { id BigInt @id @default(autoincrement()); slug String @unique  // 'mailmole'
                      namespaces String[]; monthlyBudgetMicros BigInt?; createdAt DateTime @default(now()) }
model TenantCredential { id BigInt @id @default(autoincrement()); tenantId BigInt; clientId String @unique
                      secretHash String; revokedAt DateTime?; createdAt DateTime @default(now()) }
model ToolServer    { id BigInt @id @default(autoincrement()); tenantId BigInt; name String  // 'mailmole'
                      url String; enabled Boolean @default(true); @@unique([tenantId, name]) }

model AgentRun {
  id BigInt @id @default(autoincrement())
  tenantId BigInt; agentId String; agentVersion Int
  subject String?                 // opaque 'user:42', no PII
  parentRunId BigInt?             // agent-as-tool / router trees
  trigger String                  // 'sync' | 'stream' | 'async'
  status String                   // RUNNING SUCCEEDED FAILED REFUSED CACHED NEEDS_CONFIRMATION UNAVAILABLE
  idempotencyKey String?
  inputRef Json?                  // governed by agent.storeIO
  output Json?; failReason String?
  pendingAction Json?             // write tool awaiting confirm
  provider String?; model String?
  promptTokens Int @default(0); completionTokens Int @default(0); costMicros BigInt @default(0)
  latencyMs Int?; createdAt DateTime @default(now()); finishedAt DateTime?
  @@unique([tenantId, idempotencyKey])
  @@index([tenantId, agentId, createdAt(sort: Desc)])
  @@index([tenantId, subject, createdAt(sort: Desc)])
  @@index([parentRunId])
}
model AgentStep     { id BigInt @id @default(autoincrement()); runId BigInt; idx Int
                      type String  // LLM | TOOL | GUARDRAIL
                      name String; args Json?; result Json?; ms Int?; createdAt DateTime @default(now())
                      @@index([runId, idx]) }
model AgentOverride { agentId String @id; enabled Boolean @default(true); providers String[]
                      model String?; temperature Float?; updatedAt DateTime @updatedAt }
```

`UsageLedger` is `AgentRun` itself: cost per tenant, agent or subject is a
`GROUP BY`. MailMole's `AiUsage` table is frozen once its last agent moves over.

## Run lifecycle

1. Authenticate the client credentials → tenant. Check that the agent namespace is allowed.
2. Idempotency: same `(tenant, idempotencyKey)` → return the existing run.
3. Registry lookup (`agentId@version`, latest if omitted). Check `AgentOverride.enabled`.
4. Validate `input` with zod → 400 on failure.
5. Budget check (tenant monthly budget, per-run token cap) → 429 `BUDGET_EXCEEDED`.
6. Generic guardrails: truncate, injection scan → `REFUSED` with `fallbackOutput`.
7. Runner:
   - **task**: gateway `completeJson` → `output.safeParse` → retry with the zod error up to `maxRetries` → else `FAILED` with `fallbackOutput`.
   - **loop**: model ⇄ MCP tools (args validated against the tool's schema, run token attached) until a final answer, `maxSteps`, or a `requiresConfirmation` tool → persist `pendingAction`, return `NEEDS_CONFIRMATION`. `/confirm` executes the tool and resumes from the stored step history.
8. Recorder writes steps, tokens, cost and latency. Emits an OpenTelemetry span tree (trace context propagated from the caller and into tool calls).
9. Respond, or for async runs, deliver via signed webhook (HMAC) or Kafka topic `agents.results.v1`.

## Security and privacy

- Service-to-service auth only: client credentials per tenant, rotated, secrets hashed.
- Run tokens for tools: short-lived, scoped to one run, one subject and the agent's declared tools.
- The platform persists no product content by default (`storeIO: 'refs'`). `redacted`
  stores inputs with emails and numbers masked, for debugging specific agents only.
- Domain privacy rules (restricted contacts) stay in products, enforced before
  the call (context-in) and inside tools (tool mode). The platform contract doc
  states this explicitly so new products don't assume the platform filters for them.
- Mail and transaction text is untrusted. Prompts treat it as data, the injection
  scan runs on every untrusted field, and write tools need confirmation.
- Network: platform not exposed publicly. Products reach it over the private
  network. Tool servers accept only platform-signed run tokens.

## Reliability

- SDK: timeout per call, 1 retry on 5xx and network errors with the same
  idempotency key, circuit breaker. When open, returns `fallbackOutput` with
  status `UNAVAILABLE` so product features degrade instead of erroring.
- Async queue (BullMQ on the platform's Redis): retries with backoff,
  concurrency caps per provider, a dead-letter list.
- Provider fallback chain as today, plus a per-agent `tier` so cheap agents
  (labeler) never fall back to an expensive model.

## Consumer integration

### MailMole
- Replace `src/modules/ai/` internals with the SDK. Services keep their
  method signatures (`AiLabelService.classify`, …) so controllers and the
  frontend don't change. Restricted-contact checks stay where they are.
- Add an MCP tool server module (`src/modules/agent-tools/`) exposing:
  `search_threads`, `get_thread`, `list_categories`, `create_category`,
  `delete_category`, `restrict_contact` (confirm), `propose_view_patch` (confirm).
- Chat endpoints (`/ai-mailbox/chat`, `/mole/chat`) proxy the platform's SSE
  stream to the browser.
- Remove LLM provider keys from MailMole's `.env` once the migration finishes.

### ExProf
- `exprof.txn-extractor` (context-in: one bank mail → `{ amount, currency,
  merchant, direction, occurredAt, accountHint, confidence }`) replaces regex
  merchant parsing. Low-confidence results go to ExProf's existing Review screen.
- Called async from ExProf's sync pipeline with `idempotencyKey = mail id`.

## Steps

### Phase 0: Scaffold and gateway (no agents yet)
- [ ] Create the repo (pnpm workspace: `apps/api`, `packages/contracts`, `packages/sdk`), docker-compose (Postgres :5435, Redis :6380), CI.
- [ ] Move MailMole's gateway (`llm.service.ts`, 5 providers, `llm-http.ts`, `event-stream.ts`, injection guard, their tests) into `apps/api/src/modules/gateway`.
- [ ] Add native tool calling to the gateway (OpenAI-compatible `tools`, Bedrock Converse `toolConfig`), with a JSON-protocol fallback for providers without it.
- [ ] Tenants, credentials, auth guard. Seed `mailmole` and `exprof`.

### Phase 1: Task runtime and pilot
- [ ] Registry (`@Agent()` discovery, duplicate-id boot failure, namespace enforcement).
- [ ] Task runner (schema validation, retry-with-error, `fallbackOutput`), recorder, budgets.
- [ ] `POST /v1/runs` (sync), `GET /v1/runs/:id`, `GET /v1/agents`.
- [ ] SDK: `run()` with types from contracts, timeout, retry, breaker, fallback.
- [ ] Pilot `mailmole.thread-labeler`. MailMole's `AiLabelService` switches to the SDK behind an env flag (`AGENTS_REMOTE=true`), so the old in-process path stays as an instant rollback.
- [ ] Eval suite for the labeler (ported from `ai-label.service.spec.ts` cases) run in CI against a stub provider.

### Phase 2: ExProf extractor and the rest of MailMole's task agents
- [ ] `exprof.txn-extractor` + async runs (BullMQ) + webhook delivery + idempotency.
- [ ] Migrate `thread-summarizer`, `reply-drafter`, `daily-brief`, `category-summarizer`.

### Phase 3: Loop agents and tools
- [ ] MCP client pool, run-token minting, tool allowlist per agent.
- [ ] MailMole MCP tool server module.
- [ ] Loop runner, `pendingAction` and `/confirm` resume, SSE streaming.
- [ ] Migrate `mailbox-assistant` and `ui-mole`. Delete MailMole's `ai/` internals and provider keys.

### Phase 4: Multi-agent and operations
- [ ] Agent-as-tool (`parentRunId` trees). A router agent per product if a single "ask anything" chat is wanted.
- [ ] Admin endpoints: overrides, run explorer, cost by tenant/agent. Nightly evals against real providers.
- [ ] Retention job for runs and steps.

## Adding a new agent (the workflow this exists for)

1. `agents/<product>/<agent-id>/agent.ts` + `prompt.ts`; schemas in `packages/contracts`.
2. Data the caller already has → put it in `input`. Data the agent must look up → add a tool to that product's MCP server and list it in `tools`.
3. Evals in `agents/<product>/<agent-id>/evals/`; CI must pass.
4. Deploy the platform. Bump the SDK/contracts version in the product, call `agents.run('<product>.<agent-id>', input)`.

## Notes / Decisions

1. **Agents live in the platform repo, grouped by product namespace,** not in
   product repos. That gives one place to look, one CI for evals, and one
   deploy for prompt changes. Product teams own their namespace folder (CODEOWNERS).
2. **Context-in by default, tools only for loop agents.** Keeps most agents
   pure functions and keeps privacy filtering in the product.
3. **MCP for tools.** It's the standard protocol, so we don't invent one, and third-party servers work.
4. **NestJS + Prisma + Postgres + Redis,** the same stack as MailMole and ExProf. No new operational knowledge needed.
5. **Gradual cutover behind a flag.** No big-bang migration. MailMole's in-process
   path stays as rollback until each agent has run remotely in production.

## Open questions

- Hosting: same machine/cluster as MailMole (cheap, low latency) or separate?
- Contracts distribution: private npm registry vs git dependency vs a published JSON Schema plus codegen in each product.
- Should `shared.*` agents exist from day one, or only once two products need the same agent?

## Review (2026-11-19)

Independent review against the MailMole and ExProf code. Top findings were
re-verified by hand (ExProf plan line 248; no restricted-contact check in
`category.service.ts`; `llm-http.ts:62-65` throws on empty content).

| # | Sev | Finding | Resolution |
|---|---|---|---|
| R1 | Critical | Extraction is justified by ExProf, but ExProf's plan stays rule-based and has no LLM code. The earlier in-process plan said to extract only when a 2nd product really needs agents. | **Decision pending (user).** Option A: build the in-process `agents/` module in MailMole now with this plan's contracts (`run()/stream()`, definitions, runner), and extract to this service when ExProf adopts an LLM. Option B: build the service now, cut to the MVP scope below. |
| R2 | Critical | Restricted contacts aren't centrally guaranteed. The check is copy-pasted in 4 services, **`CategoryService.summarize` skips it (live leak today)**, and `matchingThreadIds` (the future `search_threads`) doesn't filter. | One `AiEligibility` gate in MailMole (built on `ContactsService`), mandatory via a typed wrapper around every SDK call and tool result. Fix the category-summary leak immediately, independent of this plan. Add tests: zero provider calls when any participant is restricted. |
| R3 | High | The platform would store mail via `AgentRun.output`, `AgentStep.args/result` and resume history, with no purge on restrict. | `storeIO` governs outputs too. Steps store names, sizes and hashes only. TTL on runs. `DELETE /v1/subjects/:subject`, called by MailMole on restrict and account deletion. |
| R4 | High | `/confirm` (platform executes writes) is the wrong model: the token expires, there's no subject re-check, history must be stored, and the tool list contradicted the confirm rule (`create/delete_category`, missing `unrestrict_contact`). | **Platform never executes writes.** Runs end with a proposal; the product executes it (as Mole's `/apply` does today). Drop `/confirm`. Both chats migrate as task agents, so tool loops become optional (only read tools). |
| R5 | High | Gateway work is underestimated: string-only messages, both providers throw on empty text (tool-only replies), only Bedrock streams, stream fallback after the first byte duplicates text, and Zen free tier may train on prompts. | Per-provider capability matrix (`tools`, `json`, `stream`, `retention`). Per-agent provider allowlist. Never fall back after the first streamed byte. Zen is dev-only, enforced. |
| R6 | High | The task runner is JSON-only, but the summarizer streams text and the drafter returns prose; SSE was scheduled after their migration. | Task runner supports `output: 'json' \| 'text'` and streaming in Phase 1. |
| R7 | Medium | Prompts depend on product code (`LABEL_TAXONOMY`, Mole's `ViewConfigSchema` and `applyPatch`), so features span two repos. | Shared enums live in `packages/contracts`. Product-side validation (Mole patch) stays in the product and runs on the returned proposal. |
| R8 | Medium | MCP plus per-run JWT means a new session per run; no `aud`; no key rotation; `/mcp` on the public app. | For 2 first-party servers, use **internal HTTP tool endpoints**. Token gets `aud`, `jti`, JWKS rotation. Internal-only listener. MCP later for third-party tools. |
| R9 | Medium | Versioning and idempotency: only deployed versions resolve, schema changes break SDK consumers, and a mailId key blocks reprocess-by-version. | Output changes are additive within a major version. Keep N-1 version folders. Idempotency on `(tenant, agent, version, key)`. |
| R10 | Medium | No price table to compute `costMicros`; a tenant-wide budget lets one user drain everyone. | Model price map in the gateway. Per-subject rate limits plus tenant budget. |
| R11 | Medium | SDK 15s timeout vs 60s per provider × 5 providers; retries hit RUNNING runs. | Deadline header propagated to the gateway. Cancel provider calls on client disconnect. |
| R12 | Low | Labeler must branch on status (persist `[]` only on REFUSED); "move" vs rollback copy drift; no soak before deleting `ai/`; stub evals test plumbing not prompts; Prisma sketch lacks relations and enums; webhook *and* Kafka. | Fold into implementation: copy (not move) the gateway during cutover, then a 2-week soak per agent; real-provider evals nightly; proper enums and relations; one async channel (webhook) when async is needed. |

### MVP scope after review (if Option B)

Keep: sync and streaming `POST /v1/runs`, task agents only (json + text),
gateway with capability matrix, recorder storing no content, static env
client keys, namespace enforcement, SDK with fallback. MailMole-side
`AiEligibility` gate.

Defer: tool loops and MCP, `/confirm`, async (BullMQ, webhooks, Kafka),
`shared.*`, agent-as-tool and routers, Tenant/credential tables,
`AgentOverride`, full OTel tree.

### Kept as-is
Context-in default; model never supplies user id; human confirmation for
writes; code definitions with zod; fail-closed `fallbackOutput`; flag-based
cutover; per-agent tier; non-goals; namespace enforcement; `storeIO`.

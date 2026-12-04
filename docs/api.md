# API

All routes are under `/v1`. Errors: `{ statusCode, error: "<CODE>", message }`. Bodies are
validated with zod (unknown fields → `400 VALIDATION_FAILED`); rule violations →
`422 DEFINITION_INVALID` listing **every** problem.

## Auth

| Header | Who | Gets |
|---|---|---|
| `Authorization: Bearer vx_<prefix>_<secret>` | an app's API key | scopes `run` and/or `manage` |
| `Authorization: Bearer vx_admin_…` | platform admin (env `ADMIN_KEY_HASH`) | `/v1/admin/*` only |

401 = missing/unknown/revoked/expired key. 403 `CLIENT_SUSPENDED` / `SCOPE_REQUIRED`.

## Any key

| Method | Path | Returns |
|---|---|---|
| GET | `/v1/health` (no key) | `{ status, db, version, uptimeSec }`, 503 `DB_UNAVAILABLE` |
| GET | `/v1/whoami` | `{ client, scopes, keyPrefix }` |
| GET | `/v1/catalog` | `{ client, tools[{ key, description, scope, argsSchema, resultSchema }], agents[] }` |
| GET | `/v1/schema/agent-definition` | for editors (below): `{ version, schema, rules, key, patterns, defaults, maxAgentCallDepth, systemKeys, providers, defaultChain, chatAvailable }` |

## Registry, `manage` scope (own namespace only)

| Method | Path | Body / notes |
|---|---|---|
| PUT | `/v1/registry/secrets/:name` | `{ value }` (32–4096 bytes). Write-only. |
| GET | `/v1/registry/secrets` | names + `updatedAt`, never values |
| PUT | `/v1/registry/providers/:key` | `{ kind: "http", baseUrl, secretRef: "db:<name>", timeoutMs?, enabled? }` |
| GET | `/v1/registry/providers[/:key]` | own providers (`secretAvailable`, never the secret) |
| PUT | `/v1/registry/tools/:key` | `{ provider, path, description, scope?, argsSchema, resultSchema, maxResultChars?, enabled? }` |
| GET | `/v1/registry/tools[/:key][?provider=]` | own tools |
| PUT | `/v1/registry/agents/:key` | agent definition (below); returns the view + `outcome` created/updated/unchanged |
| GET | `/v1/registry/agents[/:key]` | own agents (full definition for one) |
| POST | `/v1/registry/agents/:key/validate` | agent definition; runs every save rule, **writes nothing**: always 200 `{ key, valid, problems[], outcome, document }` (shape errors are still 400) |
| GET | `/v1/registry/graph[?agent=\|?tool=]` | definition graph of own namespace (below); a focus keeps that node, what it uses and what uses it |
| PUT | `/v1/registry/apply[?plan=1]` | a `vortex.manifest.json`; returns `{ plan, created, updated, unchanged, notInManifest }` |

### Rules

- Provider key: `<client>` or `<client>-<name>` (owner = part before the first `-`); outside
  your namespace → `403 NAMESPACE_FORBIDDEN`. Only `kind: "http"` has an adapter today.
- `baseUrl`: http(s), no credentials/query/fragment. `secretRef`: `db:<name>` of an existing
  secret of yours (`env:` is admin-only).
- Tool key: `<provider>.<name>`. `path` starts with `/`. Schemas: JSON Schema 2020-12, unknown
  keywords rejected, no `$id`, ≤ 64 KB. `argsSchema.type` must be `"object"`, and no property may
  look like an identity (`userId`, `subject`, `tenantId`, `clientKey`, `accountId`, …).
- Owner/provider of an existing provider/tool can't change (`409`). No DELETE: `enabled: false`.

### Manifest

```json
{
  "version": 1,
  "client": "mailmole",
  "providers": [
    {
      "key": "mailmole", "kind": "http",
      "baseUrl": "http://localhost:3123/api/internal/agent-tools",
      "secretRef": "db:tool-signing", "timeoutMs": 5000,
      "tools": [
        { "name": "threads.get", "path": "/threads.get", "scope": "user",
          "description": "...", "argsSchema": { "type": "object" }, "resultSchema": { "type": "object" } }
      ]
    }
  ]
}
```

Apply validates everything first (problems carry paths like `providers[0].tools[1].argsSchema`),
then writes in **one transaction**. It never deletes; existing resources missing from the
manifest are listed in `notInManifest`. Scripts: `scripts/set-secret.sh`, `scripts/apply-manifest.sh`.

## Runs, `run` scope

| Method | Path | Body / returns |
|---|---|---|
| POST | `/v1/runs` | `{ agent, subject, inputs?, context?: { timezone } }` → `{ runId, status, output, failReason?, agent: { key, revision }, usage: { promptTokens, completionTokens, provider, model }, ms }`. `200` once the run starts; branch on `status` (`SUCCEEDED` / `FAILED` / `REFUSED` / `INPUT_UNRESOLVED` / `CANCELLED`); otherwise `output` is the agent's fallback. TASK agents only (a CHAT agent → `400 AGENT_KIND_MISMATCH`). Closing the connection before the answer cancels the run (`CANCELLED`), JSON or SSE. |
| GET | `/v1/runs/:id` | own run: metadata + steps (no content exists to return), with `parentRunId`, `depth` and `subRuns` (the runs of agents it called, nested, in call order) |

### Streaming a run (`delivery: "stream"` agents)

Send `Accept: text/event-stream` to `POST /v1/runs` (same body). Only agents saved with
`"delivery": "stream"` stream; any other agent → `406 STREAM_NOT_SUPPORTED`. Errors found before the
run starts (auth, unknown agent, bad inputs) are normal JSON responses; after that the response is
`200 text/event-stream` with one JSON object per `data:` line, plus `: ping` comments every 15 s:

| Event | Fields | Meaning |
|---|---|---|
| `run.started` | `runId`, `agent`, `revision` | run row created |
| `text.delta` | `text` | next piece of the answer (`<thinking>` blocks already removed) |
| `text.reset` | | discard the text sent so far: it was rejected (a validation retry follows) or it preceded tool/agent calls |
| `tool.started` / `tool.finished` | `callId`, `name` (+ `ok`, `code?`, `ms`) | the model called a tool (`name` = its `exposeAs`) |
| `agent.started` / `agent.finished` | `callId`, `name`, `agent` (+ `status`, `runId`, `ms`) | the model called another agent; it runs as a sub-run (`runId`) |
| `artifact` | `callId`, `name`, `kind`, `data`, `ids?` | a successful call whose mapping has `surface` (see Artifacts): `data` is the validated result for the client to render; right after that call's `*.finished` |
| `run.completed` | `runId`, `status`, `output`, `failReason?`, `usage`, `ms` | always last; same meaning as the JSON response. `output` is the validated final text; cache this, not the concatenated deltas |
| `error` | `code`, `message` | unexpected server error after the stream started (no `run.completed` follows) |

JSON runs return the same artifacts as `artifacts: [{ callId, name, kind, data, ids? }]` (omitted when
none). Closing the connection cancels the run (LLM request and tool calls are aborted) and records it as
`CANCELLED`. If the provider breaks mid-answer there is no fallback to another provider (text was
already sent): the run ends `FAILED` with `failReason: "stream_broken"`. Browsers never call Vortex:
the app's backend consumes these events and re-emits them in its own format.

## Sessions (CHAT agents), `run` scope

A **CHAT** agent (`"kind": "CHAT"`) is talked to in a **session**: one conversation of one end user
(`subject`) with one agent, owned by the calling client. Vortex stores the **full transcript**,
encrypted (AES-256-GCM with `SECRETS_ENCRYPTION_KEY`; without that key sessions answer
`503 SESSIONS_UNAVAILABLE`).

| Method | Path | Body / returns |
|---|---|---|
| POST | `/v1/sessions` | `{ agent, subject, title? }` → `201 { id, agent, subject, title, answering, createdAt, lastActivityAt, expiresAt }`. `title` is a plaintext label (never message content). TASK agent → `400 AGENT_KIND_MISMATCH`. |
| GET | `/v1/sessions?subject=&agent=&limit=&before=` | `{ sessions: [...] }`, most recent activity first (`limit` ≤ 100, `before` = a `lastActivityAt` for paging) |
| GET | `/v1/sessions/:id` | one session (`answering: true` while a turn runs) |
| POST | `/v1/sessions/:id/messages` | `{ content, inputs?, context? }` → one **turn**. JSON: `{ sessionId, turn, runId, status, output, failReason?, agent, usage, ms, artifacts? }` (`200` once it starts; same statuses as runs). With `Accept: text/event-stream` (`delivery: "stream"` agents): streamed, see below. `409 TURN_IN_PROGRESS` while another turn runs; bad `inputs` → `400` and nothing is recorded. Closing the connection cancels the turn. |
| GET | `/v1/sessions/:id/events?turns=&beforeTurn=` | the **full transcript**, decrypted, grouped by turn (oldest first; `turns` ≤ 100 newest, `beforeTurn` pages back, `hasMore`) |
| GET | `/v1/sessions/:id/messages?turns=&beforeTurn=` | the chat view: `{ turn, role: user/assistant, content, artifacts?, at }`; a turn without an answer shows `{ role: assistant, content: null, status, failReason?, artifacts? }`. `artifacts` = the turn's surfaced results as refs `[{ kind, name, ids? }]`: render the cards again by fetching the ids from your own API |
| DELETE | `/v1/sessions/:id` | `204`; deletes the session and its whole transcript |
| DELETE | `/v1/subjects/:subject/sessions` | `{ deleted }`: every session of one end user of this client (account deletion, privacy) |

Another client's session (or an expired one) answers `404 SESSION_NOT_FOUND`.

**Transcript events** (`GET …/events`): each has `seq` (order in the session), `type`, `name` (the
tool/agent name the model used), `callId` (pairs a call with its result), `subRunId`, `status`,
`createdAt`, `data` (decrypted; `null` with `unreadable: true` if it can't be decrypted):

| type | `data` | |
|---|---|---|
| `user_message` | `{ content }` | the message sent |
| `tool_call` / `agent_call` | `{ tool \| agent, arguments }` | every call the model made, before it runs |
| `tool_result` | `{ content }` | exactly what the model received; `status` `ok` / error code / `BLOCKED` |
| `agent_result` | `{ content, output, failReason?, usage }` | **the called agent's response**; `status` = its run status; `subRunId` = its run (`GET /v1/runs/:id`) |
| `assistant_message` | `{ content }` | the validated answer |
| `artifact` | `{ kind, ids? }` | a surfaced result (right after its `*_result`, same `callId`). Refs only: the full result is in the `*_result` event |
| `error` / `cancelled` | `{ status, reason }` / `{ reason }` | the turn ended without an answer |

**Memory:** each turn the model gets the earlier `SUCCEEDED` turns (at most `memory.maxTurns`, then
newest whole turns within `memory.maxTokens`, estimated at 4 chars/token) as real chat turns,
**including** their tool/agent calls and results, then the new message. Failed or cancelled turns
are recorded but not replayed. If the agent currently offers no tools, earlier tool rounds are left
out (the plain messages remain). The user's message is the request itself and isn't
injection-scanned; exposed inputs, tool results and agent results are handled as in runs.

**Retention:** a session expires `memory.retentionDays` after its last activity; each turn expires
`retentionDays` after it started (so old turns of a long-running chat go too). Expired rows are
invisible at once and deleted by an hourly purge.

**Streaming a turn:** the run events above, except the run's start/end become the turn's:

| Event | Fields |
|---|---|
| `turn.started` | `sessionId`, `turn`, `runId`, `agent`, `revision` |
| `text.delta`, `text.reset`, `tool.*`, `agent.*`, `artifact`, `error` | as for runs |
| `turn.completed` | `sessionId`, `turn`, `runId`, `status`, `output`, `failReason?`, `usage`, `ms`: sent after the turn is recorded and the session is free again (no `artifacts`: they were streamed) |

## Agent definition

```json
{
  "description": "Classify one thread into 1-3 labels.",
  "instructions": "Classify the thread into 1 to 3 labels from {{input.labels}}.",
  "kind": "TASK",
  "outputMode": "JSON",
  "delivery": "response",
  "agents": [],
  "outputSchema": { "type": "object", "required": ["labels"], "properties": { "labels": { "type": "array", "maxItems": 3, "items": { "enum": ["Finance", "Bills"] } } } },
  "fallbackOutput": { "labels": [] },
  "model": { "provider": "bedrock", "temperature": 0.1, "maxTokens": 300 },
  "limits": { "maxRetries": 1, "timeoutMs": 20000 },
  "inputs": [
    { "name": "threadId", "source": "USER", "schema": { "type": "integer" }, "exposeToModel": false },
    { "name": "labels", "source": "DEFAULT", "schema": { "type": "array" }, "defaultValue": ["Finance", "Bills"], "overridable": true },
    { "name": "today", "source": "SYSTEM", "systemKey": "now", "schema": { "type": "string" } },
    { "name": "thread", "source": "TOOL", "tool": "mailmole.threads.get",
      "argsMapping": { "threadId": { "$from": "input.threadId" }, "maxMessages": 5 }, "schema": { "type": "object" } }
  ]
}
```

Input fields: `name`, `source` (USER/DEFAULT/SYSTEM/TOOL), `schema`, `required` (true), `trust`
(DEFAULT/SYSTEM → TRUSTED, USER → UNTRUSTED, TOOL always UNTRUSTED), `exposeToModel` (true),
`maxChars` (12000), `overridable` (DEFAULT/TOOL), `defaultValue` (DEFAULT), `systemKey` (SYSTEM:
`now`, `timezone`), `tool` + `argsMapping` (TOOL; values are literals or `{ "$from": "input.x" | "system.now" }`).

On-demand tools (the **model** decides whether to call them):

```json
"tools": [
  { "tool": "mailmole.threads.search", "exposeAs": "search_mail", "maxCalls": 3 },
  { "tool": "mailmole.threads.get", "exposeAs": "read_thread", "descriptionOverride": "Read one thread in detail.", "maxCalls": 4 }
],
"limits": { "maxSteps": 5, "maxToolCallsPerStep": 3, "maxTotalTokens": 20000 }
```

`exposeAs`: the name the model sees (`^[a-z][a-z0-9_]{0,63}$`, unique per agent). Defaults:
`maxCalls` 3, `maxSteps` 4, `maxToolCallsPerStep` 3, no token budget.

Agent calls (the **model** may call another agent like a tool; it runs as a **sub-run**):

```json
"agents": [
  { "agent": "mailmole.thread-summarizer", "exposeAs": "summarize_thread", "maxCalls": 2 },
  { "agent": "mailmole.reply-suggester", "exposeAs": "suggest_replies", "descriptionOverride": "Use only when the user asks for replies.", "maxCalls": 1 }
]
```

What the calling model sees for each: `name` = `exposeAs`; `description` = the child's `description`
(or `descriptionOverride`) plus a generated line, e.g. `Takes: threadId: integer. Returns: text.`;
`parameters` = the child's USER inputs as a JSON Schema. `GET /v1/registry/agents/:key` returns this
as `asCallable`. So **every agent's `description` must say what it can do** (20–1000 chars): it's the
contract other agents read. The child runs through the same runtime (its own inputs, TOOL prefetch,
guards, validation, own tools/agent calls) with the parent's subject, inside the parent's deadline,
cancellation and token budget (`limits.maxTotalTokens` of every ancestor counts the whole tree).
Only a `SUCCEEDED` child's output goes back (capped at 16k chars, injection-scanned); otherwise the
model gets an error (`ARGS_INVALID` = its arguments failed the child's input schemas, no sub-run;
`AGENT_FAILED` / `AGENT_REFUSED` / `AGENT_INPUT_UNRESOLVED` …). A parent's `usage` includes its
sub-runs. Default `maxCalls` 3 (max 10); `maxToolCallsPerStep` counts tools and agents together.

**Artifacts** (`surface` on a tool or agent mapping): when such a call succeeds, its validated result
goes **straight to the client** as well as to the model, so the client can render it (e.g. as cards)
and the model only has to write the prose around it:

```json
"tools": [{ "tool": "mailmole.messages.search", "exposeAs": "find_messages",
            "surface": { "kind": "mailmole.messages", "idPath": "$.messages[*].threadId" } }],
"agents": [{ "agent": "mailmole.reply-drafter", "exposeAs": "draft_reply",
             "surface": { "kind": "mailmole.draft", "idPath": "$.draftId" } }]
```

- `kind` (`<app>.<thing>`, lowercase): which renderer the client uses. The contract for `data` is the
  tool's `resultSchema` (checked on every call) or the agent's `outputSchema`, so **only JSON agents**
  can be surfaced.
- `idPath` (optional): where the ids are, `$` then `.field` / `[*]` steps. Checked at save time
  against that schema (must end at a string/number). Up to 100 distinct ids are picked from each
  result; sessions keep them (`artifact` events, `artifacts` in `/messages`) so the client can show
  the cards again later from its own API.
- Only successful calls are surfaced (a failed tool or a failed sub-run isn't). A result the injection
  guard withholds from the model is still surfaced: the client renders data, it doesn't follow it.
- Only the agent the app runs surfaces; mappings inside called agents (sub-runs) don't reach the client.

CHAT agents (`"kind": "CHAT"`, talked to in sessions):

```json
{
  "kind": "CHAT",
  "description": "Chats with the user about their mail; finds threads and summarizes them.",
  "instructions": "You help the user with their email. Use search_mail and summarize_thread.",
  "outputMode": "TEXT",
  "delivery": "stream",
  "memory": { "maxTurns": 20, "maxTokens": 12000, "retentionDays": 30 },
  "fallbackOutput": "Sorry, I can't answer right now.",
  "tools": [{ "tool": "mailmole.threads.search", "exposeAs": "search_mail" }],
  "agents": [{ "agent": "mailmole.thread-summarizer", "exposeAs": "summarize_thread" }]
}
```

`memory` defaults: `maxTurns` 20 (1–50), `maxTokens` 12000 (1k–100k), `retentionDays` 30 (1–365).
Inputs work as for TASK agents: USER inputs come with each message (`inputs`), and exposed inputs
reach the model in a `<data>` block at the start of the new message.

Save rules (422, all problems listed): output schema compiles and `fallbackOutput` matches it
(TEXT: string fallback, no schema); per-source fields; unique input names; tools exist, are
enabled and usable by the owner; required tool args mapped, literals valid; `$from` references
exist, no cycles; instructions use only TRUSTED `{{input.x}}`; model provider known and allowed;
on-demand tools exist, are usable/enabled, mapped once, with unique `exposeAs`, and a
tool-capable provider is configured; agent calls: the child exists, is the owner's, enabled, not the
agent itself, `exposeAs` unique across tools and agents, no call cycles, call chains at most 3 deep
(counting agents that already call this one); `delivery: "stream"` needs `outputMode: "TEXT"`; `kind: "CHAT"` needs `outputMode: "TEXT"`
and `SECRETS_ENCRYPTION_KEY`, and can't be called by other agents (only TASK agents are callable, and
an agent others call can't become CHAT); `memory` is for CHAT only; `surface`: valid `kind`, `idPath`
well-formed and present in the tool's `resultSchema` / child's `outputSchema`, surfaced agents must be
JSON. Unchanged definitions don't create revisions (revisions saved before a field existed
compare as if they had its default, e.g. `delivery: "response"`, `kind: "TASK"`).

## Editors: schema, validate, graph (S5)

What a visual editor (the future Vortex frontend, or an app's own settings UI) reads. No content,
no secrets, no URLs.

**`GET /v1/schema/agent-definition`** (any key; also `/v1/admin/schema/agent-definition`):

- `schema`: JSON Schema 2020-12 of the definition document, **generated from the same zod schema
  that checks `PUT …/agents/:key`** (so it can't drift). Fields carry `description`, defaults, ranges;
  `pattern` on `exposeAs`, input `name` and surface `kind` is an editor hint (the validator enforces it).
- `rules`: the cross-field / registry rules the schema can't express (`{ path, rule }`), as text.
- `key`, `patterns`, `defaults` (limits, memory, maxCalls, input maxChars), `maxAgentCallDepth`, `systemKeys`.
- This Vortex right now: `providers` an agent may pin (`{ name, defaultModel, tools, stream, jsonMode }`),
  `defaultChain` (order when none is pinned), `chatAvailable` (CHAT needs the encryption key).
- `version` (1): bumped when the document shape changes.

**`POST /v1/registry/agents/:key/validate`**: the authoritative check. Same validator as a save, so
`problems` equals what a save would return in its 422; `document` is the normalized definition (defaults
filled in); `outcome` is created/updated/unchanged against the current revision.

**`GET /v1/registry/graph`** (manage; admin: `/v1/admin/graph[?client=][&agent=|&tool=]`):

```json
{ "nodes": [
    { "id": "agent:mailmole.chat", "type": "agent", "key": "…", "owner": "…", "kind": "CHAT", "outputMode": "TEXT", "delivery": "stream", "enabled": true, "revision": 3, "description": "…" },
    { "id": "input:mailmole.labeler#thread", "type": "input", "agent": "…", "name": "thread", "source": "TOOL", "required": true, "trust": "UNTRUSTED", "exposeToModel": true, "systemKey": null, "description": null },
    { "id": "tool:mailmole.threads.get", "type": "tool", "key": "…", "owner": "…", "provider": "mailmole", "scope": "user", "enabled": true, "description": "…" },
    { "id": "provider:mailmole", "type": "provider", "key": "mailmole", "owner": "mailmole", "kind": "http", "enabled": true } ],
  "edges": [
    { "from": "agent:mailmole.chat", "to": "tool:mailmole.messages.search", "type": "uses_tool", "exposeAs": "search_mail", "maxCalls": 3, "surface": { "kind": "mailmole.messages", "idPath": "$.messages[*].threadId" } } ],
  "warnings": [ { "node": "input:mailmole.labeler#thread", "message": "fetches tool \"mailmole.threads.get\" is disabled" } ],
  "focus": { "node": "tool:mailmole.threads.get", "affectedAgents": ["mailmole.chat", "mailmole.labeler"] } }
```

Edge types: `has_input` (agent → input), `fetches` (TOOL input → tool, before the model), `depends_on`
(TOOL input → input its `argsMapping` reads), `uses_tool` (agent → on-demand tool), `calls_agent`
(agent → agent), `hosted_by` (tool → provider). `warnings`: saved definitions that would fail now
(something they use was disabled later). `focus` (only with `?agent=`/`?tool=`; agent wins if both):
`affectedAgents` = every agent that reaches the node, i.e. what may break if it changes. A reference
outside the caller's namespace appears as `{ id, type, key, external: true }`. Unknown focus, or another
client's → 404.

## Admin (`/v1/admin`, platform admin key)

| Method | Path | Body / notes |
|---|---|---|
| PUT | `/admin/clients/:key` | `{ name, status?: ACTIVE\|SUSPENDED }`; key: 2–32 lowercase letters/digits, no `-`; reserved: admin, platform, vortex, system. Suspension applies immediately. |
| GET | `/admin/clients[/:key]` | one client includes its keys (prefix, scopes, usage), never key material |
| POST | `/admin/clients/:key/keys` | `{ scopes: ["run"\|"manage"], label?, expiresAt? }` → **plaintext key, once** |
| DELETE | `/admin/keys/:prefix` | revoke (immediate here; ≤ 30 s on other instances) |
| PUT/GET | `/admin/clients/:key/secrets[/:name]` | set / list a client's secrets |
| PUT | `/admin/apply[?plan=1]` | apply a manifest for any client (`manifest.client`) |
| PUT | `/admin/providers/:key` | as the registry route + `owner`; may use `secretRef: "env:NAME"` |
| GET | `/admin/providers[/:key]`, `/admin/tools[/:key][?provider=]` | all clients |
| PUT | `/admin/tools/:key` | as the registry route |
| POST | `/admin/tools/:key/test-call` | `{ client, subject, args }` → executor result (always 200). **Disabled in production.** |
| PUT/GET | `/admin/agents[/:key]` | any client's agents, same rules |
| POST | `/admin/agents/:key/validate` | as the registry route, any client |
| GET | `/admin/graph[?client=][&agent=\|&tool=]` | definition graph of every client (or one) |
| GET | `/admin/schema/agent-definition` | same as `/v1/schema/agent-definition` |
| POST | `/admin/agents/:key/dry-run` | `{ subject, inputs?, context? }` → run result + `trace` (steps, resolved inputs, prompt, raw answers, provider errors). Runs as the owner, **persists nothing. Disabled in production.** |

## Onboarding a new app (the whole flow)

```bash
# platform admin
curl -X PUT  $V/v1/admin/clients/acme       -H "$ADMIN" -d '{"name":"Acme"}'
curl -X POST $V/v1/admin/clients/acme/keys  -H "$ADMIN" -d '{"scopes":["run","manage"]}'   # → vx_… (once)

# the app team, with its own key (VORTEX_KEY)
openssl rand -base64 48 > signing.txt                        # also configured in the app's tool server
./scripts/set-secret.sh tool-signing < signing.txt
./scripts/apply-manifest.sh vortex.manifest.json --plan
./scripts/apply-manifest.sh vortex.manifest.json      # providers, tools AND agents
curl $V/v1/catalog -H "Authorization: Bearer $VORTEX_KEY"

# the app's backend, with a run-only key
curl -X POST $V/v1/runs -H "Authorization: Bearer $RUN_KEY" -d '{"agent":"acme.summarizer","subject":"user:7","inputs":{…}}'
```

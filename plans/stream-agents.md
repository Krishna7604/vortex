# Stream agents: sessions, streaming, and agents that call agents

**Status:** Done: S1 (streaming) and S2 (agent calls) done 2026-11-21; S3 (sessions + CHAT kind) done 2026-11-22; S4 (artifacts) done 2026-11-24; S5 (definition schema, validate, graph) done 2026-11-25. All steps done; next: MailMole mailbox chat (separate plan). Architecture agreed 2026-11-21 (D1 revised to full transcripts; agent descriptions are capability contracts)
**Started:** 2026-11-21
**Updated:** 2026-11-25
**Builds on:** `agent-runtime-v1.md` (task agents, tools, model loop: done), `platform-generalization.md`.
**First consumer:** MailMole's new AI mailbox (a single chat; results shown as openable mail cards).

## Goal (as stated, 2026-11-21)

- Two types of agents:
  - **Task agents**: what exists today (inputs → model, optionally tools → one output).
  - **Stream agents**: a chat, **session-based**, with **sessions and chat history stored in Vortex**,
    output **streamed**. They can **call other agents** (like tool calls), spawn several task agents
    for specific work, analyze what they return, and answer.
- Reuse the existing architecture: inputs, outputs (one-time or streamed), tool calls and **agent calls**
  all configured the same declarative way.
- Everything configurable, so a future Vortex frontend can show and edit agents visually.
- Order: this architecture → MailMole's AI mailbox on it → another integration → Vortex frontend.

## Review of the idea

| # | Point | Verdict | Design decision |
|---|---|---|---|
| S1 | Two agent types | ✅ | One agent model, two **kinds** (`TASK`, `CHAT`). A kind is a preset over independent, configurable dimensions (memory, delivery, callables), not a second runtime. The visual editor shows one shape. |
| S2 | Agents call agents like tools | ✅, and it fits exactly | A child agent becomes a callable in the existing model loop. Its USER inputs become the call's argument schema; its validated output is the call's result. It runs as a **sub-run** (linked to the parent run) through the same runtime, guards and recording. |
| S3 | Spawn several task agents | ✅ | Parallel calls in one step already work for tools; the same path runs parallel sub-runs (bounded per step). |
| S4 | Stream output | ✅ with one rule | Text is streamed as the model writes the final answer. While tools/agents run, the stream carries **progress events**, not partial text. Gateway rule: never fall back to another provider after the first streamed byte (review R5). |
| S5 | "Return the emails on the right side, openable" | ⚠️ needs a new concept | If the model re-types email lists, it costs tokens and can invent emails. **Artifacts:** a callable's validated result can be **surfaced** straight to the client as a typed artifact event (e.g. `mailmole.messages`), carrying **ids**, which the client renders and opens from its own API. The model also sees the result and writes the prose. |
| S6 | Actions on the shown emails | ✅, but not in Vortex | Opening, marking read, replying are MailMole UI → MailMole API. The agent may *propose* an action (e.g. a draft) as an artifact; the user triggers it in MailMole. "Vortex never writes product data" still holds. |
| S7 | Chat history stored in Vortex: **the entire transcript**, including agent calls and each called agent's response (user, 2026-11-21) | ⚠️ **deliberate exception to "no content stored"** | Sessions store the full ordered transcript as **events**: user and assistant messages, tool calls + results, agent calls + the child agent's output, artifacts, errors. Encrypted at rest (AES-256-GCM, AAD-bound); retention per agent (default 30 days); purge per session and per subject. A tool mapping may opt down to `record: "refs"` (ids only) where a product needs it. Run/step tables stay metadata-only. Decision D1 (revised). |
| S11 | Every agent says what it can do (user, 2026-11-21) | ✅ | The agent `description` is its **capability contract**: it's what a calling agent's model reads to decide when to call it, exactly like a tool description. Required and checked at save time; Vortex appends a generated **"Takes / Returns"** line from the input and output schemas so callers also know the call shape and result. |
| S8 | Everything configurable | ✅ for composition | Capabilities stay code (tools, artifact renderers in the client UI); **composition** (which agents, tools, callables, memory, delivery, limits) is data. Definitions are declarative and validated centrally, which is exactly what a visual editor needs. |
| S9 | Who calls streams | ✅ decided | Only product backends call Vortex; the browser can't tell Vortex exists (D4). The backend re-emits the stream in its own event format. |
| S10 | (not mentioned) Concurrency, cancellation, cost | ⚠️ | One active turn per session (409 otherwise); client disconnect aborts the turn (LLM + tool + sub-runs); turn budget = tokens of the parent **and** all sub-runs; sub-agent depth limit. |

## Concepts

```
Agent (one table, one validator, one runtime)
 ├─ description WHAT IT CAN DO: its capability contract, read by any agent that calls it
 ├─ kind        TASK | CHAT                                   (preset)
 ├─ inputs      USER | DEFAULT | SYSTEM | TOOL                (as today)
 ├─ callables   ─┬─ tools   (agent_tools, as today)
 │               └─ agents  (agent_calls: NEW)               "agent call" = tool call to another agent
 ├─ output      TEXT | JSON                                    (as today)
 ├─ delivery    response | stream                              (NEW: how the caller receives it)
 ├─ memory      none | session { maxTurns, maxTokens, retentionDays }   (NEW: CHAT only)
 └─ surface     per callable: emit its result as an artifact   (NEW)
```

| | TASK (today) | CHAT (new) |
|---|---|---|
| Invoked by | `POST /v1/runs` | `POST /v1/sessions/:id/messages` |
| State | none | session: history of user/assistant messages (+ artifact refs) |
| Delivery | response (stream optional, e.g. the thread summary) | stream (response optional) |
| Callables | tools | tools + agents (TASK agents in v1) |
| Output | TEXT / JSON per schema | TEXT (assistant message) + artifacts |
| Typical use | label, summarize, draft, brief | AI mailbox chat, assistants |

## Runtime: one engine

Today's runtime loop (`runtime.service.ts`) is reused. Three additions plug into it:

```
                ┌──────────── RuntimeService.execute (existing) ────────────┐
request ──► inputs ──► guard ──► prompt ──► MODEL LOOP ──► output ──► finish │
                │                    ▲             │                         │
     (CHAT) session memory ─────────┘             │ callable calls:          │
       last N turns become                         │  ├─ tool  → ToolExecutor (existing)
       messages before the new one                 │  └─ agent → SubAgentRunner → execute(child) (recursion,
                │                                  │             parentRunId, depth+1, shared budget)
     RunEmitter (NEW): no-op for response delivery,│
       SSE writer for stream delivery ◄────────────┘  text.delta, tool/agent started/finished, artifact, done
```

### Agent calls (sub-runs)

0. **What the calling model sees** (built at run time, like a tool spec):
   - `name` = the mapping's `exposeAs`;
   - `description` = the child agent's `description` (or the mapping's `descriptionOverride`), plus a generated
     line from its schemas, e.g. *"Takes: threadId (integer). Returns: text."* or *"Returns JSON: { labels: string[] ≤3,
     chips: string[] }"*;
   - `parameters` = JSON Schema of the child's caller-supplied inputs.
   So linking an agent needs no extra prompt work: the parent knows what it does, what to pass, and what comes back.
1. **Save time:** the child exists, is usable by the parent's owner (`AccessPolicy`), is a `TASK` agent (v1),
   has no TOOL inputs the caller can't satisfy, the call graph has **no cycle**, and **depth ≤ 3**. The child's
   **USER inputs** (minus `exposeToModel:false` plumbing that must come from the model anyway) form the JSON
   Schema the model sees. `exposeAs`, `descriptionOverride` and `maxCalls` work like tool mappings.
2. **Run time:** the model calls `summarize_thread({ threadId: 881 })` → `SubAgentRunner` runs the child with the
   parent's caller, subject and **remaining** deadline, and a **shared token budget** → child run row has
   `parent_run_id` and `depth` → the child's validated output (or its fallback + status) returns to the
   parent model as the call result → the parent analyzes it and continues.
3. Parallel agent calls in one step run in parallel (`maxToolCallsPerStep` covers tools and agents).
4. The client sees `agent.started` / `agent.finished { status }`, not the child's internal steps. The run tree
   is visible to the owner/admin via `GET /v1/runs/:id`.

### Artifacts (results the UI renders)

A callable mapping can declare `surface: { kind: "mailmole.messages" }`. When the call succeeds, Vortex emits
`artifact { kind, callId, data }` to the stream, where `data` is the **validated** tool/agent result (the tool's
result schema is the artifact's contract). The client registers renderers per `kind` (MailMole: message cards
that open in the side panel). **Stored in history as references only** (`{ kind, ids }`, ids chosen by an
`idPath` in the mapping, e.g. `"$.messages[*].threadId"`), never the content.

### Streaming

- **Gateway:** `completeStream()` on providers: OpenAI-compatible (`stream: true`, SSE deltas, incl.
  `tool_calls` deltas assembled into calls) and Bedrock (`converse-stream`, AWS event-stream framing: port
  MailMole's `event-stream.ts`). No fallback after the first byte. Providers without streaming: one-shot
  completion emitted as a single `text.delta` (same contract).
- **Events (SSE, `data: {json}`):**

| event | payload | when |
|---|---|---|
| `turn.started` | `{ sessionId, messageId, runId }` | first |
| `text.delta` | `{ text }` | final answer being written |
| `tool.started` / `tool.finished` | `{ callId, name, status }` | model-chosen tool |
| `agent.started` / `agent.finished` | `{ callId, agent, status, ms }` | agent call |
| `artifact` | `{ kind, callId, data }` | surfaced result |
| `turn.completed` | `{ messageId, status, usage }` | last (status like runs: SUCCEEDED / FAILED / REFUSED …) |
| `error` | `{ code, message }` | then the stream closes |

- **TASK agents can stream too** (`delivery: stream`, TEXT, no tools): unblocks the thread summary's
  word-by-word display (`POST /v1/runs` with `Accept: text/event-stream`).

### Sessions: the full transcript

A session belongs to **(client, subject, agent)**. Only the same client may read or write it; the subject must match.

**Everything that happens in a session is recorded, in order, as events** (user decision 2026-11-21):

| event | content stored (encrypted) | example |
|---|---|---|
| `user_message` | the text | "last 5 messages from Ravi" |
| `tool_call` | tool, exposeAs, arguments | `find_messages {from:"ravi", limit:5}` |
| `tool_result` | status + result (or ids only if the mapping says `record: "refs"`) | 5 message summaries |
| `agent_call` | child agent, exposeAs, arguments, sub-run id | `summarize_thread {threadId: 881}` → run 120 |
| `agent_result` | **the child agent's response**: status + its output (or fallback) + usage | "- Ravi asks for the invoice by Friday [1]" |
| `artifact` | kind + data/ids shown to the user | `mailmole.messages` (5 cards) |
| `assistant_message` | the streamed answer, final text | "Here are Ravi's last 5 emails…" |
| `error` / `cancelled` | code, message | client disconnected |

Events are grouped by **turn** (one user message → everything until `turn.completed`) and linked to the turn's run
and to each sub-run, so the session reads like the chat **and** shows exactly which agents were consulted and what
each answered. Child agents' *internal* steps (their own tool calls) stay in their run tree (metadata); the session
records what they **returned**.

- **A turn:** lock the session → append `user_message` → load memory → run → every tool/agent call and result is
  appended as it happens (so a crash mid-turn still leaves the record) → append `assistant_message` → unlock.
- **Memory for the model:** the last `memory.maxTurns` turns (capped by `memory.maxTokens`) are replayed as real chat
  turns **including** earlier tool/agent calls and results (both provider formats support this), so "summarize the
  second one" works. Oldest turns drop out of the window first; they stay in the stored transcript.
- **One active turn per session** (status `RUNNING` → second POST gets `409 TURN_IN_PROGRESS`).
- **Cancellation:** client disconnect → `AbortSignal` through gateway, tool executor and sub-runs; a `cancelled` event closes the turn.
- **Retention:** events expire after `memory.retentionDays` (default 30) via a daily purge job.
- **Privacy note (accepted trade-off):** transcripts can contain mail-derived content (tool results, summaries).
  Mitigations: encryption at rest, retention, `DELETE /v1/subjects/:subject/sessions` (e.g. on account deletion),
  and `record: "refs"` per tool mapping. A contact restricted *later* is not retro-scrubbed from old transcripts
  (content is encrypted and not searchable); products that need that call the per-subject purge.

## Data model (Drizzle; expand-only migration)

```
agents            + kind (agent_kind: TASK|CHAT, default TASK)
                  + delivery (agent_delivery: response|stream, default response)
                  + memory jsonb  { maxTurns, maxTokens, retentionDays }   (CHAT only)
agent_tools       + surface jsonb  { kind, idPath }   (nullable)
agent_calls       NEW (id, agent_id FK cascade, child_agent_id FK, expose_as, description_override,
                       max_calls, surface jsonb)   unique(agent_id, expose_as), unique(agent_id, child_agent_id)
agent_runs        + parent_run_id FK self (nullable), depth int default 0, session_id FK (nullable),
                  + status gets CANCELLED
agent_run_steps   + kind AGENT_CALL (origin MODEL), name = child agent key
sessions          NEW (id uuid PK, client_id FK, agent_id FK, subject, title, status IDLE|RUNNING,
                       created_at, last_activity_at, expires_at)   index(client_id, subject, last_activity_at desc)
session_turns     NEW (id, session_id FK cascade, seq, run_id FK, status, started_at, finished_at, usage jsonb)
                       unique(session_id, seq)
session_events    NEW (id, session_id FK cascade, turn_id FK cascade, seq,
                       type user_message|assistant_message|tool_call|tool_result|agent_call|agent_result|artifact|error|cancelled,
                       name (tool/agent key or exposeAs; plaintext, for listing), call_id, sub_run_id FK nullable,
                       status, ciphertext, iv, tag, created_at)
                       unique(session_id, seq), index(turn_id)
```

Event payloads are encrypted with `SECRETS_ENCRYPTION_KEY` (AAD = `sessionId:seq`), same scheme as secrets; the
event type, name, status and ids stay plaintext so transcripts can be listed and filtered without decrypting.
Run/step tables stay metadata-only.

## API

```
CHAT (client key, run scope)
  POST   /v1/sessions                       { agent, subject, title? }          → { sessionId }
  GET    /v1/sessions?subject=&agent=        list (title, lastActivityAt)
  GET    /v1/sessions/:id/events?before=     full transcript (decrypted), grouped by turn
  GET    /v1/sessions/:id/messages?before=   chat view only (user + assistant messages + artifacts)
  POST   /v1/sessions/:id/messages          { content, clientMessageId? }
                                             Accept: text/event-stream → SSE events; else JSON (final message)
  DELETE /v1/sessions/:id                    purge one session
  DELETE /v1/subjects/:subject/sessions      purge everything of a user (account deletion, privacy)

TASK (unchanged) + streaming: POST /v1/runs with Accept: text/event-stream (delivery: stream agents)

Definitions (manage scope; manifest too)
  agent document gains: kind, delivery, memory, tools[].surface, agents[] (agent calls)
  GET /v1/schema/agent-definition            JSON Schema of the definition document (for a future visual editor)
```

## Save-time rules (added to AgentValidatorService)

- `description` 20–1000 chars and required for every agent: it's the capability contract callers read.
- `kind: CHAT` needs `memory`, TEXT output, and may have callables; `kind: TASK` can't have `memory`. TASK agents **may** call agents (changed 2026-11-21 while building S2: otherwise depth > 1 is impossible, and orchestrating task agents are useful on their own); only the *called* agent must be TASK.
- `delivery: stream` needs a provider able to stream (or accepts one-shot emulation) and TEXT output.
- Agent calls: child exists, usable, enabled, `TASK`, unique `exposeAs` across tools **and** agents, no cycles, depth ≤ 3.
- `surface`: `kind` matches `^[a-z][a-z0-9-]*\.[a-z][a-z0-9-.]*$`; `idPath` resolves in the callable's result schema.
- `memory`: `maxTurns` 1–50, `maxTokens` 1k–100k, `retentionDays` 1–365.

## Example: MailMole's new AI mailbox (next step after this architecture)

```json
{
  "key": "mailmole.mailbox-assistant",
  "kind": "CHAT",
  "delivery": "stream",
  "memory": { "maxTurns": 20, "maxTokens": 12000, "retentionDays": 30 },
  "instructions": "You help the user with their email. Find mail with find_messages; when you show mail, the user sees it as cards on the right, so don't re-list every field. Use summarize_thread / draft_reply when asked. Today is {{input.today}}.",
  "outputMode": "TEXT",
  "inputs": [{ "name": "today", "source": "SYSTEM", "systemKey": "now", "schema": { "type": "string" } }],
  "tools": [
    { "tool": "mailmole.messages.search", "exposeAs": "find_messages", "maxCalls": 4,
      "surface": { "kind": "mailmole.messages", "idPath": "$.messages[*].threadId" } }
  ],
  "agents": [
    { "agent": "mailmole.thread-summarizer", "exposeAs": "summarize_thread", "maxCalls": 3 },
    { "agent": "mailmole.reply-generator", "exposeAs": "draft_reply", "maxCalls": 2,
      "surface": { "kind": "mailmole.draft" } }
  ]
}
```

"Last 5 messages from Ravi" → `find_messages({ from: "ravi", limit: 5 })` (new MailMole tool) → `artifact
mailmole.messages` (cards, right side, openable) → the model writes one line of prose → `turn.completed`.
"Summarize the second one" → history has the refs → `summarize_thread({ threadId })` → sub-run of the existing
task agent → streamed answer.

## Steps

### S1: Streaming foundation
- [x] Gateway `completeStream()` for OpenAI-compatible (incl. tool-call deltas) and Bedrock converse-stream (port event-stream framing); no fallback after first byte; one-shot emulation. (2026-11-21)
- [x] `RunEmitter` in the runtime (no-op / SSE); events `run.started`, `text.delta`, `text.reset` (before a validation retry), `run.completed`, `error`; `<thinking>` filtered across chunks; client disconnect → abort → `CANCELLED`. (2026-11-21)
- [x] `delivery: stream` for TASK agents (`POST /v1/runs` SSE; migration 0004 adds `agents.delivery` and run status `CANCELLED`). Pilot: `mailmole.thread-summarizer` streaming. (2026-11-21)
  - Live: MailMole route → first text at 1.1 s (Vortex direct: 2.0 s, 20 deltas), cached on SUCCEEDED; restricted thread
    blocked locally / `INPUT_UNRESOLVED` in 30 ms; browser closing at 0.4 s → run `CANCELLED` in Vortex.
  - Found while applying: revision snapshots saved before 0004 lacked `delivery`, so every agent looked "updated".
    Fixed with `SNAPSHOT_FIELD_DEFAULTS` merged on read (regression e2e test).
  - D4 kept: MailMole re-emits its own events (`text`, new `reset`); the browser never sees Vortex event names.

### S2: Agent calls
- [x] Agent `description` = capability contract: required (20–1000 chars); generated "Takes / Returns" line from schemas appended in the spec the calling model sees; also readable as `asCallable` on `GET /v1/registry/agents/:key`. (2026-11-21)
- [x] `agent_calls` table (migration 0005), definition field `agents[]`, save rules (exists, owner's, enabled, not self, no cycles, depth ≤ 3 counting callers above, `exposeAs` unique across tools+agents); manifests may define caller + child together (children written first). "Child must be TASK" applies once CHAT exists (S3); until then every agent is TASK, and TASK agents may call agents (needed for depth > 1). (2026-11-21)
- [x] Sub-runs: `RuntimeService.runAgentCall` runs the child via `execute()` with parent subject, remaining deadline, signal and a `TokenBudget` chained to the parent's; `parent_run_id`, `depth`; `AGENT_CALL` steps; `agent.*` and `tool.*` events; parent `usage` includes sub-runs. Streaming agents may now have tools/agent calls (a round ending in calls is withdrawn with `text.reset`). (2026-11-21)
  - Live (Bedrock Nova Micro, temporary agent `mailmole.s2-demo`, now disabled): "What is thread 218 about? … suggest replies" →
    the model called `summarize_thread` and `suggest_replies` **in parallel**; sub-runs 452 (0.7 s) and 453 (1.1 s); answer streamed at 3.5 s.
    Restricted thread 151 → child `INPUT_UNRESOLVED` → parent told the user it can't share it.
- [x] Run tree in `GET /v1/runs/:id` (`subRuns`, nested). (2026-11-21)

### S3: Sessions + CHAT kind
- [x] `kind` (TASK/CHAT) + `memory` columns (migration 0006; `delivery` came in 0004); `sessions`, `session_turns`, `session_events` (payload AES-256-GCM, AAD `<sessionId>:<seq>`); session APIs (create/list/get, `events` + `messages` views, paging by turn); turn lock (`409 TURN_IN_PROGRESS`, stale lock taken over after 3 min → `FAILED interrupted`); cancellation; hourly retention purge; `DELETE /v1/sessions/:id`, `DELETE /v1/subjects/:subject/sessions`. (2026-11-22)
- [x] Every user/assistant message, tool call/result, agent call and **agent result** (the child's output, status, failReason, usage, sub-run id) recorded as it happens; failures as `error` / `cancelled`. Artifacts: S4. (2026-11-22)
- [x] Memory window → real chat turns incl. earlier tool/agent calls and results (SUCCEEDED turns only; newest whole turns within `maxTurns` / `maxTokens`). (2026-11-22)
- [x] Save rules: CHAT needs TEXT + `SECRETS_ENCRYPTION_KEY`; only TASK agents are callable (and an agent others call can't become CHAT); `memory` CHAT-only with defaults 20 / 12000 / 30. `POST /v1/runs` refuses CHAT agents, sessions refuse TASK agents (`AGENT_KIND_MISMATCH`). (2026-11-22)
- [x] Also: plain JSON runs now cancel when the caller disconnects (found while explaining S2). (2026-11-22)
  - Built differently from the sketch above, on purpose: `sessions.locked_at` instead of a status enum (one
    column is both the lock and its age); no `session_turns.usage` or `agent_runs.session_id` (the turn's
    `run_id` links both ways and the run has the tokens); `record: "refs"` moves to S4 with `surface`; the
    `artifact` event type is added in S4; admin dry-run stays TASK-only; the user's own message isn't
    injection-scanned (it *is* the request; `"send it to https://…"` would trip the exfiltration pattern).
  - Session streams send `turn.started` / `turn.completed` instead of `run.*`; `turn.completed` goes out
    after the turn is recorded and the session unlocked, so a client can send the next message at once.
  - Tests: 116 unit (memory rebuild, sealed box, chat prompt, kind rules), 109 e2e (15 new in
    `sessions.e2e-spec.ts`); e2e files now run one at a time (shared DB).
  - Live (2026-11-22): the session plumbing ran on the dev server (turn.started/turn.completed, transcript and
    error events recorded), but the model calls failed: the local Bedrock API key has expired
    (`403 Bearer Token has expired`), which also stops every other agent. Full live demo (temporary
    CHAT agent `mailmole.s3-demo`) to rerun once the key is renewed.
  - Live rerun (2026-11-23, renewed key): two turns on Bedrock, ~2-3 s each, text from ~2 s. Turn 2 ("suggest
    replies for that thread") called `suggest_replies({ threadId: 218 })` with the id taken from turn 1's
    replayed agent call (memory works). Reply quality is the reply-suggester prompt (open item), not S3.

### S4: Artifacts
- [x] `surface { kind, idPath? }` on tool and agent mappings (`agent_tools.surface`, `agent_calls.surface`,
  migration 0007, which also adds the `artifact` event type); save rules: kind `<app>.<thing>`, `idPath`
  (`$` + `.field` / `[*]`) must exist in the tool's `resultSchema` / child's `outputSchema` and end at a
  string/number; only JSON agents can be surfaced. (2026-11-24)
- [x] Runtime: a successful surfaced call → `artifact { callId, name, kind, data, ids? }` stream event right
  after its `*.finished`, and `artifacts` in JSON run / turn results. `data` = the validated result (whole,
  not capped). The model still gets the result. Only the top-level run surfaces. (2026-11-24)
- [x] Sessions: the full result stays in `*_result` (decision 2026-11-23, below); an `artifact` event right
  after it keeps `{ kind, ids }`; `GET /messages` attaches the turn's refs `[{ kind, name, ids }]` to its
  answer so a client can redraw cards from its own API. Memory doesn't replay `artifact` events. (2026-11-24)
  - Decisions (user, 2026-11-23): (1) keep full results in the transcript; refs are an extra `artifact`
    event, not a replacement (`record: "refs"` to save memory tokens stays a possible later option, not
    built); (2) a surfaced tool must have a result schema (always true: `tools.result_schema` is required
    and every result is validated); (3) JSON agents can be surfaced, TEXT agents can't.
  - Also decided while building: a result the injection guard withholds from the model is still surfaced
    (the client renders data, it doesn't follow it); failed calls / sub-runs are never surfaced; up to
    100 distinct ids per artifact; an empty result still yields an artifact (`ids: []`) so the client can
    show "nothing found".
  - Tests: 122 unit (+6: idPath, surface save rules), 113 e2e (+4: streamed artifacts + transcript refs +
    `/messages` refs + memory, JSON `artifacts`, definition round-trip, save errors).
  - Live (2026-11-24, Bedrock): `mailmole.s3-demo` revision 2 surfaces `search_mail` (`mailmole.threads`,
    `$.threads[*].threadId`) and `suggest_replies` (`mailmole.reply-options`). The `artifact` event, the
    transcript ref and the `/messages` refs all appeared; a failed search (`ARGS_INVALID`) and a failed
    sub-run (`INPUT_UNRESOLVED`) correctly produced none. MailMole's `threads.search` returned no threads
    for the keywords tried, so a live artifact with ids is still to be seen (comes with the MailMole
    `messages.search` tool); the e2e covers ids.

### S5: Definition schema for editors
- [x] `GET /v1/schema/agent-definition` (any key; admin mirror): JSON Schema 2020-12 of the definition, **generated
  from the request zod schema** (`z.toJSONSchema`, `io: "input"`) so it can't drift from what the API accepts;
  field descriptions and editor `pattern` hints live in the DTO's `.meta()`. Plus the rules the schema can't
  express (`DEFINITION_RULES`), key/patterns, save-time defaults, depth limit, system keys, and this Vortex's
  allowed LLM providers / default chain / whether CHAT is available. (2026-11-25)
- [x] `POST /v1/registry/agents/:key/validate` (+ admin): every save rule, nothing written, always 200
  `{ valid, problems, outcome, document }`: the authoritative check an editor runs on a draft. (2026-11-25)
- [x] Graph read API `GET /v1/registry/graph[?agent=|?tool=]` (+ `/v1/admin/graph[?client=]`): nodes (agent,
  input, tool, provider), typed edges (`has_input`, `fetches`, `depends_on`, `uses_tool`, `calls_agent`,
  `hosted_by`, with exposeAs/maxCalls/surface), `warnings` for saved definitions that would fail now (disabled
  tool/provider/agent), and a focus mode returning the node, what it uses, what uses it and `affectedAgents`.
  Pure builder `agents/definition/definition-graph.ts`; loader `registry/services/graph.service.ts`. (2026-11-25)
  - Also decided while building: no new tables or migration (read-only over current definitions); the graph
    holds no instructions, URLs or secret refs; references outside the caller's namespace appear as `external`
    stubs; an unknown or foreign focus is a 404 either way; validate returns 200 with problems (an editor checks
    drafts constantly; a 422 would read as a failure) while a save keeps its 422.
  - Tests: 131 unit (+9: schema generation matches the request schema, graph build/warnings/stubs/focus),
    120 e2e (+7: schema route, validate valid/invalid/scopes, graph namespace/edges/no-secrets, focus,
    warnings after disabling a tool, admin views).
  - Live (2026-11-25, real DB): MailMole's graph has 11 agents, 21 inputs, 2 tools, 1 provider, 43 edges, no
    warnings; focusing `mailmole.threads.get` lists the 9 agents that depend on it. Schema: 14 fields, providers
    `bedrock`, CHAT available.

### Then (separate plans)
- MailMole: `messages.search` tool, SSE proxy route, new chat UI (cards + side panel), `mailmole.mailbox-assistant` (CHAT).
- Another integration; then the Vortex frontend (visual configuration).

## Decisions (all decided by the user, 2026-11-21)

- **D1 History storage (revised by user 2026-11-21):** store the **entire transcript** per session, including tool
  calls/results and agent calls with each child agent's response; encrypted at rest; 30-day default retention;
  purge per session and per subject; optional `record: "refs"` per tool mapping.
- **D2 One model, two kinds** (presets over memory / delivery / callables) rather than two separate systems. **Agreed.**
- **D3 Agent calls v1:** children must be TASK agents, depth ≤ 3, no cycles; chat-calls-chat later if needed. **Agreed.**
- **D4 (stricter, user 2026-11-21): the browser must not even know Vortex exists.** Only product backends call
  Vortex (keys and URL server-side). The backend translates Vortex's stream into **its own** event format; no
  Vortex event names, run/session ids, agent keys, provider names or error texts reach the browser. Products may
  map Vortex session ids to their own conversation ids. (The future Vortex frontend is an admin tool on Vortex itself.)

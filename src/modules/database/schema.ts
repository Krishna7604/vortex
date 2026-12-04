// Vortex database schema (Drizzle). Single file on purpose: drizzle-kit loads
// it directly, and keeping it self-contained avoids ESM `.js` relative-import
// resolution issues in the CLI. Column names are camelCase in TS and
// snake_case in Postgres via `casing: 'snake_case'` (set in BOTH
// drizzle.config.ts and the runtime client, see database.module.ts).
//
// Design source: plans/agent-runtime-v1.md § 8.
//
// No raw SQL (decision 2026-11-20): the database enforces only what Drizzle's
// builders express: types, NOT NULL, UNIQUE, foreign keys, enums. Business
// rules (input source fields, agent key namespace, expose_as format, positive
// limits, JSON output needs a schema) are enforced by the admin validators
// before any write. See docs/database.md § Rules.
import { relations } from 'drizzle-orm';
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';

// ---------------------------------------------------------------- enums

/** Where an agent input's value comes from (see plan § 4). */
export const inputSource = pgEnum('input_source', ['USER', 'DEFAULT', 'SYSTEM', 'TOOL']);

/** Only TRUSTED inputs may be rendered into an agent's instructions (plan § 5). */
export const inputTrust = pgEnum('input_trust', ['TRUSTED', 'UNTRUSTED']);

/** Values the platform itself provides to SYSTEM inputs. */
export const systemInputKey = pgEnum('system_input_key', ['now', 'timezone']);

export const outputMode = pgEnum('output_mode', ['JSON', 'TEXT']);

export const runStatus = pgEnum('run_status', [
  'RUNNING',
  'SUCCEEDED',
  'FAILED',
  'REFUSED',
  'INPUT_UNRESOLVED',
  'CANCELLED',
]);

/** How a caller receives an agent's output: one JSON response, or a stream of events (SSE). */
export const agentDelivery = pgEnum('agent_delivery', ['response', 'stream']);

/** TASK: inputs → one output. CHAT: a session-based conversation (POST /v1/sessions/:id/messages). */
export const agentKind = pgEnum('agent_kind', ['TASK', 'CHAT']);

/** What one session transcript event records (plans/stream-agents.md § Sessions). */
export const sessionEventType = pgEnum('session_event_type', [
  'user_message',
  'assistant_message',
  'tool_call',
  'tool_result',
  'agent_call',
  'agent_result',
  'error',
  'cancelled',
  'artifact',
]);

export const stepKind = pgEnum('step_kind', ['INPUT', 'TOOL_CALL', 'LLM_CALL', 'VALIDATION', 'GUARD', 'AGENT_CALL']);

/** Who triggered a tool call: the runtime before the model, or the model itself. */
export const callOrigin = pgEnum('call_origin', ['PREFETCH', 'MODEL']);

export const clientStatus = pgEnum('client_status', ['ACTIVE', 'SUSPENDED']);

/** API key scopes: `run` executes agents/tools, `manage` edits the key owner's own namespace. */
export const keyScope = pgEnum('key_scope', ['run', 'manage']);

/** How a provider's tools are invoked. Only `http` has an adapter so far (platform-generalization G4). */
export const providerKind = pgEnum('provider_kind', ['http', 'builtin', 'mcp', 'rest', 'agent']);

/** `user`: answers for one end user (needs a subject). `service`: no per-user data. */
export const toolScope = pgEnum('tool_scope', ['user', 'service']);

// ---------------------------------------------------------------- shared columns

const id = () => bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity();
const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

// ---------------------------------------------------------------- clients

/** An app using Vortex (consumer and/or tool provider). Its key is its namespace. */
export const clients = pgTable('clients', {
  id: id(),
  key: text().notNull().unique(), // 'mailmole': agents 'mailmole.*', providers 'mailmole' / 'mailmole-*'
  name: text().notNull(),
  status: clientStatus().notNull().default('ACTIVE'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** API keys. Only the sha256 is stored; `prefix` identifies a key in lists and revocation. */
export const clientApiKeys = pgTable(
  'client_api_keys',
  {
    id: id(),
    clientId: bigint({ mode: 'number' })
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    prefix: text().notNull().unique(),
    hash: text().notNull().unique(),
    scopes: keyScope().array().notNull(),
    label: text(),
    expiresAt: timestamp({ withTimezone: true }),
    revokedAt: timestamp({ withTimezone: true }),
    lastUsedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('client_api_keys_client_id_idx').on(t.clientId)],
);

/** Client-owned secrets (e.g. tool-signing keys), AES-256-GCM encrypted. Never returned by any API. */
export const secrets = pgTable(
  'secrets',
  {
    id: id(),
    ownerClientId: bigint({ mode: 'number' })
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    ciphertext: text().notNull(), // base64
    iv: text().notNull(), // base64
    tag: text().notNull(), // base64
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('secrets_owner_name_uq').on(t.ownerClientId, t.name)],
);

// ---------------------------------------------------------------- tools

/** A product service that hosts tools. Belongs to exactly one client. */
export const toolProviders = pgTable('tool_providers', {
  id: id(),
  key: text().notNull().unique(), // '<owner>' or '<owner>-<name>', e.g. 'mailmole', 'mailmole-crm'
  ownerClientId: bigint({ mode: 'number' })
    .notNull()
    .references(() => clients.id), // no cascade: a client with providers can't be deleted by accident
  kind: providerKind().notNull().default('http'),
  baseUrl: text().notNull(), // http kind: 'http://localhost:3123/api/internal/agent-tools'
  secretRef: text(), // 'env:NAME' (platform admin only) | 'db:<name>' (owner's secrets). Never the secret.
  config: jsonb().notNull().default({}), // adapter settings for non-http kinds
  timeoutMs: integer().notNull().default(5000),
  enabled: boolean().notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** One read-only HTTP endpoint on a provider. */
export const tools = pgTable(
  'tools',
  {
    id: id(),
    key: text().notNull().unique(), // 'mailmole.threads.get'
    providerId: bigint({ mode: 'number' })
      .notNull()
      .references(() => toolProviders.id),
    path: text().notNull(), // '/threads.get'
    description: text().notNull(), // shown to the model when used on demand
    argsSchema: jsonb().notNull(), // JSON Schema
    resultSchema: jsonb().notNull(), // JSON Schema
    maxResultChars: integer().notNull().default(12000),
    scope: toolScope().notNull().default('user'),
    enabled: boolean().notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('tools_provider_id_idx').on(t.providerId)],
);

// ---------------------------------------------------------------- agents

export const agents = pgTable(
  'agents',
  {
    id: id(),
    key: text().notNull().unique(), // '<owner client>.<name>', e.g. 'mailmole.thread-labeler'
    ownerClientId: bigint({ mode: 'number' })
      .notNull()
      .references(() => clients.id), // only the owner may run it (grants: later)
    description: text().notNull(),
    instructions: text().notNull(), // {{input.x}} allowed for TRUSTED inputs only
    kind: agentKind().notNull().default('TASK'),
    outputMode: outputMode().notNull(),
    delivery: agentDelivery().notNull().default('response'),
    memory: jsonb(), // CHAT only: { maxTurns, maxTokens, retentionDays }
    outputSchema: jsonb(), // required when outputMode = JSON
    fallbackOutput: jsonb().notNull(),
    model: jsonb().notNull().default({}), // { provider?, model?, temperature?, maxTokens? }
    limits: jsonb().notNull().default({}), // { maxSteps?, maxToolCallsPerStep?, maxRetries?, ... }
    enabled: boolean().notNull().default(true),
    revision: integer().notNull().default(1), // bumped on every save
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
);

/** A named value the agent receives. Exactly one source per input (plan § 4). */
export const agentInputs = pgTable(
  'agent_inputs',
  {
    id: id(),
    agentId: bigint({ mode: 'number' })
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    name: text().notNull(), // 'thread'
    description: text(),
    source: inputSource().notNull(),
    schema: jsonb().notNull(), // JSON Schema of the value
    required: boolean().notNull().default(true),
    trust: inputTrust().notNull(),
    exposeToModel: boolean().notNull().default(true),
    maxChars: integer().notNull().default(12000),
    overridable: boolean().notNull().default(false), // DEFAULT/TOOL: caller may supply the value instead
    defaultValue: jsonb(), // DEFAULT only
    systemKey: systemInputKey(), // SYSTEM only
    toolId: bigint({ mode: 'number' }).references(() => tools.id), // TOOL only
    argsMapping: jsonb(), // TOOL only: { "threadId": { "$from": "input.threadId" } }
  },
  (t) => [
    uniqueIndex('agent_inputs_agent_name_uq').on(t.agentId, t.name),
    index('agent_inputs_tool_id_idx').on(t.toolId),
  ],
);

/** On-demand tool: the MODEL chooses whether to call it during the run. */
export const agentTools = pgTable(
  'agent_tools',
  {
    id: id(),
    agentId: bigint({ mode: 'number' })
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    toolId: bigint({ mode: 'number' })
      .notNull()
      .references(() => tools.id),
    exposeAs: text().notNull(), // name the model sees: 'search_mail'
    descriptionOverride: text(),
    maxCalls: integer().notNull().default(3), // per run
    surface: jsonb().$type<{ kind: string; idPath?: string }>(), // artifact settings (null: result only goes to the model)
  },
  (t) => [
    uniqueIndex('agent_tools_agent_expose_as_uq').on(t.agentId, t.exposeAs),
    uniqueIndex('agent_tools_agent_tool_uq').on(t.agentId, t.toolId),
    index('agent_tools_tool_id_idx').on(t.toolId),
  ],
);

/**
 * Agent call: another agent the MODEL may call like a tool. The child runs as a sub-run
 * (its own agent_runs row, parent_run_id set) and its validated output is the call's result.
 */
export const agentCalls = pgTable(
  'agent_calls',
  {
    id: id(),
    agentId: bigint({ mode: 'number' })
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    childAgentId: bigint({ mode: 'number' })
      .notNull()
      .references(() => agents.id), // no cascade: an agent another agent calls can't be deleted
    exposeAs: text().notNull(), // name the calling model sees: 'summarize_thread'
    descriptionOverride: text(),
    maxCalls: integer().notNull().default(3), // per run
    surface: jsonb().$type<{ kind: string; idPath?: string }>(), // artifact settings (null: result only goes to the model)
  },
  (t) => [
    uniqueIndex('agent_calls_agent_expose_as_uq').on(t.agentId, t.exposeAs),
    uniqueIndex('agent_calls_agent_child_uq').on(t.agentId, t.childAgentId),
    index('agent_calls_child_agent_id_idx').on(t.childAgentId),
  ],
);

/** Append-only snapshot of the full definition document on every save. */
export const agentRevisions = pgTable(
  'agent_revisions',
  {
    id: id(),
    agentId: bigint({ mode: 'number' })
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    revision: integer().notNull(),
    snapshot: jsonb().notNull(), // agent + inputs + tools exactly as saved
    createdBy: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('agent_revisions_agent_revision_uq').on(t.agentId, t.revision)],
);

// ---------------------------------------------------------------- runs (metadata only, never content)

export const agentRuns = pgTable(
  'agent_runs',
  {
    id: id(),
    agentId: bigint({ mode: 'number' })
      .notNull()
      .references(() => agents.id), // no cascade: run history outlives agent edits; disable agents instead of deleting
    agentRevision: integer().notNull(),
    clientId: bigint({ mode: 'number' })
      .notNull()
      .references(() => clients.id),
    subject: text().notNull(), // opaque end-user id from the client, e.g. 'user:42'
    // Sub-runs (agent calls): the run whose model called this agent; depth 0 = called by an app.
    parentRunId: bigint({ mode: 'number' }).references((): AnyPgColumn => agentRuns.id, { onDelete: 'set null' }),
    depth: integer().notNull().default(0),
    status: runStatus().notNull().default('RUNNING'),
    failReason: text(),
    provider: text(),
    model: text(),
    promptTokens: integer().notNull().default(0),
    completionTokens: integer().notNull().default(0),
    latencyMs: integer(),
    createdAt: createdAt(),
    finishedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index('agent_runs_agent_created_idx').on(t.agentId, t.createdAt.desc()),
    index('agent_runs_client_id_created_idx').on(t.clientId, t.createdAt.desc()),
    index('agent_runs_client_id_subject_created_idx').on(t.clientId, t.subject, t.createdAt.desc()),
    index('agent_runs_parent_run_id_idx').on(t.parentRunId),
  ],
);

export const agentRunSteps = pgTable(
  'agent_run_steps',
  {
    id: id(),
    runId: bigint({ mode: 'number' })
      .notNull()
      .references(() => agentRuns.id, { onDelete: 'cascade' }),
    idx: integer().notNull(),
    kind: stepKind().notNull(),
    name: text().notNull(), // input name, tool key, called agent key, provider, validator
    origin: callOrigin(), // TOOL_CALL / AGENT_CALL
    ok: boolean().notNull(),
    code: text(), // error/refusal code
    ms: integer(),
    bytes: integer(), // size of the result/output, never the content
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('agent_run_steps_run_idx_uq').on(t.runId, t.idx),
  ],
);

// ---------------------------------------------------------------- sessions (CHAT agents: the full transcript, encrypted)

/**
 * One conversation of an end user (subject) with a CHAT agent. `lockedAt` is set while a turn runs
 * (one turn at a time); a lock older than SESSION_LOCK_STALE_MS is treated as abandoned.
 */
export const sessions = pgTable(
  'sessions',
  {
    id: uuid().primaryKey().defaultRandom(),
    clientId: bigint({ mode: 'number' })
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    agentId: bigint({ mode: 'number' })
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    subject: text().notNull(),
    title: text(), // a label set by the app (plaintext: never message content)
    lockedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    lastActivityAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp({ withTimezone: true }).notNull(), // lastActivityAt + memory.retentionDays
  },
  (t) => [
    index('sessions_client_subject_activity_idx').on(t.clientId, t.subject, t.lastActivityAt.desc()),
    index('sessions_agent_id_idx').on(t.agentId),
    index('sessions_expires_at_idx').on(t.expiresAt),
  ],
);

/** One user message and everything until its answer. Linked to the run that produced it. */
export const sessionTurns = pgTable(
  'session_turns',
  {
    id: id(),
    sessionId: uuid()
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    seq: integer().notNull(), // 1, 2, 3… per session
    runId: bigint({ mode: 'number' }).references(() => agentRuns.id, { onDelete: 'set null' }),
    status: runStatus().notNull().default('RUNNING'),
    failReason: text(),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp({ withTimezone: true }),
    expiresAt: timestamp({ withTimezone: true }).notNull(), // startedAt + memory.retentionDays
  },
  (t) => [
    uniqueIndex('session_turns_session_seq_uq').on(t.sessionId, t.seq),
    index('session_turns_run_id_idx').on(t.runId),
    index('session_turns_expires_at_idx').on(t.expiresAt),
  ],
);

/**
 * The transcript: every message, tool call/result and agent call/result, in order. The payload is
 * AES-256-GCM encrypted (AAD "<sessionId>:<seq>"); type, name, ids and status stay plaintext so
 * transcripts can be listed without decrypting.
 */
export const sessionEvents = pgTable(
  'session_events',
  {
    id: id(),
    sessionId: uuid()
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    turnId: bigint({ mode: 'number' })
      .notNull()
      .references(() => sessionTurns.id, { onDelete: 'cascade' }),
    seq: integer().notNull(), // 1, 2, 3… per session, in the order things happened
    type: sessionEventType().notNull(),
    name: text(), // tool/agent name the model used (exposeAs)
    callId: text(), // pairs a *_call with its *_result
    subRunId: bigint({ mode: 'number' }).references(() => agentRuns.id, { onDelete: 'set null' }), // agent_result: the child's run
    status: text(), // results: 'ok' / error code / child run status
    ciphertext: text().notNull(), // base64
    iv: text().notNull(), // base64
    tag: text().notNull(), // base64
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('session_events_session_seq_uq').on(t.sessionId, t.seq),
    index('session_events_turn_id_idx').on(t.turnId),
    index('session_events_sub_run_id_idx').on(t.subRunId),
  ],
);

// ---------------------------------------------------------------- relations (query API only, no DB effect)

export const clientsRelations = relations(clients, ({ many }) => ({
  apiKeys: many(clientApiKeys),
  secrets: many(secrets),
  providers: many(toolProviders),
  agents: many(agents),
  runs: many(agentRuns),
  sessions: many(sessions),
}));

export const clientApiKeysRelations = relations(clientApiKeys, ({ one }) => ({
  client: one(clients, { fields: [clientApiKeys.clientId], references: [clients.id] }),
}));

export const secretsRelations = relations(secrets, ({ one }) => ({
  owner: one(clients, { fields: [secrets.ownerClientId], references: [clients.id] }),
}));

export const toolProvidersRelations = relations(toolProviders, ({ one, many }) => ({
  owner: one(clients, { fields: [toolProviders.ownerClientId], references: [clients.id] }),
  tools: many(tools),
}));

export const toolsRelations = relations(tools, ({ one, many }) => ({
  provider: one(toolProviders, { fields: [tools.providerId], references: [toolProviders.id] }),
  usedAsInput: many(agentInputs),
  usedOnDemand: many(agentTools),
}));

export const agentsRelations = relations(agents, ({ one, many }) => ({
  owner: one(clients, { fields: [agents.ownerClientId], references: [clients.id] }),
  inputs: many(agentInputs),
  tools: many(agentTools),
  calls: many(agentCalls, { relationName: 'caller' }),
  calledBy: many(agentCalls, { relationName: 'child' }),
  revisions: many(agentRevisions),
  runs: many(agentRuns),
  sessions: many(sessions),
}));

export const agentCallsRelations = relations(agentCalls, ({ one }) => ({
  agent: one(agents, { fields: [agentCalls.agentId], references: [agents.id], relationName: 'caller' }),
  child: one(agents, { fields: [agentCalls.childAgentId], references: [agents.id], relationName: 'child' }),
}));

export const agentInputsRelations = relations(agentInputs, ({ one }) => ({
  agent: one(agents, { fields: [agentInputs.agentId], references: [agents.id] }),
  tool: one(tools, { fields: [agentInputs.toolId], references: [tools.id] }),
}));

export const agentToolsRelations = relations(agentTools, ({ one }) => ({
  agent: one(agents, { fields: [agentTools.agentId], references: [agents.id] }),
  tool: one(tools, { fields: [agentTools.toolId], references: [tools.id] }),
}));

export const agentRevisionsRelations = relations(agentRevisions, ({ one }) => ({
  agent: one(agents, { fields: [agentRevisions.agentId], references: [agents.id] }),
}));

export const agentRunsRelations = relations(agentRuns, ({ one, many }) => ({
  agent: one(agents, { fields: [agentRuns.agentId], references: [agents.id] }),
  client: one(clients, { fields: [agentRuns.clientId], references: [clients.id] }),
  parent: one(agentRuns, { fields: [agentRuns.parentRunId], references: [agentRuns.id], relationName: 'subRuns' }),
  children: many(agentRuns, { relationName: 'subRuns' }),
  steps: many(agentRunSteps),
}));

export const agentRunStepsRelations = relations(agentRunSteps, ({ one }) => ({
  run: one(agentRuns, { fields: [agentRunSteps.runId], references: [agentRuns.id] }),
}));

export const sessionsRelations = relations(sessions, ({ one, many }) => ({
  client: one(clients, { fields: [sessions.clientId], references: [clients.id] }),
  agent: one(agents, { fields: [sessions.agentId], references: [agents.id] }),
  turns: many(sessionTurns),
  events: many(sessionEvents),
}));

export const sessionTurnsRelations = relations(sessionTurns, ({ one, many }) => ({
  session: one(sessions, { fields: [sessionTurns.sessionId], references: [sessions.id] }),
  run: one(agentRuns, { fields: [sessionTurns.runId], references: [agentRuns.id] }),
  events: many(sessionEvents),
}));

export const sessionEventsRelations = relations(sessionEvents, ({ one }) => ({
  session: one(sessions, { fields: [sessionEvents.sessionId], references: [sessions.id] }),
  turn: one(sessionTurns, { fields: [sessionEvents.turnId], references: [sessionTurns.id] }),
}));

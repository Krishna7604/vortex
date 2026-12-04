/** '<owner client>.<name>', e.g. 'mailmole.thread-labeler'. */
export const AGENT_KEY_PATTERN = /^[a-z][a-z0-9]{1,31}\.[a-z][a-z0-9-]{0,63}$/;
export const INPUT_NAME_PATTERN = /^[a-z][a-zA-Z0-9_]{0,63}$/;
export const SYSTEM_KEYS = ['now', 'timezone'] as const;

/** Name the model sees for an on-demand tool (also what LLM APIs accept). */
export const EXPOSE_AS_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

/** Artifact kind the client renders, '<app>.<thing>' (e.g. 'mailmole.messages'). */
export const SURFACE_KIND_PATTERN = /^[a-z][a-z0-9]{0,31}(\.[a-z][a-z0-9-]{0,63}){1,3}$/;

export const DEFAULT_LIMITS = { maxRetries: 1, timeoutMs: 30_000, maxOutputChars: 8_000, maxSteps: 4, maxToolCallsPerStep: 3, maxTotalTokens: null as number | null };
export const DEFAULT_TOOL_MAX_CALLS = 3;
export const DEFAULT_AGENT_MAX_CALLS = 3;
/** Longest chain of agent calls below the agent an app runs (A → B → C → D = 3); sub-run depth never exceeds it. */
export const MAX_AGENT_CALL_DEPTH = 3;
export const DEFAULT_MAX_CHARS = 12_000;

/**
 * Values for definition fields added after some revisions were saved. Merged under every stored
 * snapshot on read, so an old revision compares equal to the same definition re-sent today (no
 * spurious new revisions) and reads show the effective value. Add an entry with each new field.
 */
export const SNAPSHOT_FIELD_DEFAULTS = { kind: 'TASK', delivery: 'response', agents: [], memory: null } as const;

/** CHAT agents: how much of the session the model sees, and how long transcripts are kept. */
export const DEFAULT_MEMORY = { maxTurns: 20, maxTokens: 12_000, retentionDays: 30 };

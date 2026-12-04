import type { ChatMessage, ToolCall } from '../../gateway/types/llm.types.js';

export type RunStatus = 'SUCCEEDED' | 'FAILED' | 'REFUSED' | 'INPUT_UNRESOLVED' | 'CANCELLED';

export interface RunRequest {
  agent: string;
  subject: string;
  inputs: Record<string, unknown>;
  context: { timezone?: string };
}

export interface RunResult {
  /** Tokens include sub-runs (agent calls): what this request cost in total. */
  runId: number | null;
  status: RunStatus;
  output: unknown;
  failReason?: string;
  agent: { key: string; revision: number };
  usage: { promptTokens: number; completionTokens: number; provider: string | null; model: string | null };
  ms: number;
  /** Results of calls whose mapping has `surface`, in the order they finished (absent when none). */
  artifacts?: Artifact[];
}

/**
 * A call result sent straight to the client to render (decision: the full result also stays with the
 * model and in the transcript; the transcript's `artifact` event keeps only kind + ids).
 */
export interface Artifact {
  kind: string;
  /** The call that produced it, and the name the model used for it (exposeAs). */
  callId: string;
  name: string;
  /** The validated tool result / called agent's output. */
  data: unknown;
  /** Picked by the mapping's idPath (absent without one). */
  ids?: (string | number)[];
}

/** Metadata-only step (never content). */
export interface StepRecord {
  kind: 'INPUT' | 'TOOL_CALL' | 'LLM_CALL' | 'VALIDATION' | 'GUARD' | 'AGENT_CALL';
  name: string;
  origin?: 'PREFETCH' | 'MODEL';
  ok: boolean;
  code?: string;
  ms?: number;
  bytes?: number;
}

/** Where a run's records go: the database (real runs) or an in-memory trace (dry-run). */
export interface RunStartMeta {
  agentId: number;
  agentRevision: number;
  clientId: number;
  subject: string;
  /** Agent calls: the calling run, and how deep this sub-run is (0 = run by an app). */
  parentRunId: number | null;
  depth: number;
}

export interface RunSink {
  start(meta: RunStartMeta): Promise<number | null>;
  /** Sink for a sub-run (an agent this run calls). */
  child(agentKey: string): RunSink;
  step(step: StepRecord): Promise<void>;
  finish(result: Omit<RunResult, 'agent' | 'output' | 'runId'>): Promise<void>;
  /** Dry-run only: content for debugging (resolved inputs, prompt, raw answers). No-op for real runs. */
  trace(key: string, value: unknown): void;
}

/** How one model-chosen call ended (what the model was told, plus details for the transcript). */
export interface CallOutcome {
  /** The tool message the model receives. */
  message: Extract<ChatMessage, { role: 'tool' }>;
  /** 'ok', an error code (UNKNOWN_TOOL, ARGS_INVALID, …) or 'BLOCKED' (result withheld by the injection guard). */
  status: string;
  /** Agent calls that started a sub-run: the child's own result. */
  subRun?: { runId: number | null; status: RunStatus; output: unknown; failReason?: string; usage: RunResult['usage'] };
  /** The call succeeded and its mapping has `surface`. */
  artifact?: Pick<Artifact, 'kind' | 'data' | 'ids'>;
}

/**
 * Receives a CHAT turn's tool and agent calls as they happen (sessions write them to the
 * transcript). Only the top-level run records; sub-runs keep their internals in the run tree.
 */
export interface TranscriptRecorder {
  /** Every call the model asked for in one round, before any of them runs. */
  calls(calls: { call: ToolCall; kind: 'tool' | 'agent'; target: string | null }[]): Promise<void>;
  result(call: ToolCall, kind: 'tool' | 'agent', outcome: CallOutcome): Promise<void>;
  /** A result that was surfaced (right after its result). */
  artifact(call: ToolCall, artifact: NonNullable<CallOutcome['artifact']>): Promise<void>;
}

/** A CHAT turn: earlier turns (memory window), the new user message, and where calls are recorded. */
export interface ChatTurn {
  history: ChatMessage[];
  message: string;
  recorder: TranscriptRecorder;
}

import type { RunEvent } from '../../runtime/types/run-events.types.js';
import type { Artifact, RunResult, RunStatus } from '../../runtime/types/runtime.types.js';
import type { sessionEventType } from '../../database/schema.js';

export type SessionEventType = (typeof sessionEventType.enumValues)[number];

/** A transcript event after decryption. `data` is null when it can't be decrypted (key changed). */
export interface DecodedEvent {
  seq: number;
  type: SessionEventType;
  name: string | null;
  callId: string | null;
  subRunId: number | null;
  status: string | null;
  createdAt: Date;
  data: Record<string, unknown> | null;
}

/**
 * Encrypted payload per event type:
 *   user_message / assistant_message  { content }
 *   tool_call                         { tool, arguments }        (tool: key, null if the model named no offered tool)
 *   agent_call                        { agent, arguments }
 *   tool_result                       { content }                (exactly what the model received)
 *   agent_result                      { content, output?, failReason?, usage? }   (the called agent's response)
 *   error                             { status, reason }
 *   cancelled                         { reason }
 *   artifact                          { kind, ids? }             (a surfaced result: refs only; data is in the *_result)
 */
export type EventPayload = Record<string, unknown>;

/** Session stream events: run events, with the run's start/end replaced by the turn's. */
export type TurnEvent =
  | Exclude<RunEvent, { type: 'run.started' } | { type: 'run.completed' }>
  | { type: 'turn.started'; sessionId: string; turn: number; runId: number | null; agent: string; revision: number }
  | ({ type: 'turn.completed'; sessionId: string; turn: number } & Omit<TurnResult, 'sessionId' | 'turn' | 'agent' | 'artifacts'>);

/** What one message to a session returns (JSON) / what turn.completed carries (SSE). */
export interface TurnResult {
  sessionId: string;
  turn: number;
  runId: number | null;
  status: RunStatus;
  output: unknown;
  failReason?: string;
  agent: RunResult['agent'];
  usage: RunResult['usage'];
  ms: number;
  /** JSON only (streams get each as an `artifact` event when it happens). */
  artifacts?: Artifact[];
}

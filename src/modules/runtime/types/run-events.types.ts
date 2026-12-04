import type { Artifact, RunStatus } from './runtime.types.js';

/**
 * Vortex run stream events (SSE `data: {json}`). Product backends translate these into their
 * own formats; browsers never see them (decision D4).
 */
export type RunEvent =
  | { type: 'run.started'; runId: number | null; agent: string; revision: number }
  | { type: 'text.delta'; text: string }
  /** Text already streamed was rejected and will be regenerated, or turned out to precede tool/agent calls: discard it. */
  | { type: 'text.reset' }
  /** The model called a tool (`name` = the name it was given, `exposeAs`). */
  | { type: 'tool.started'; callId: string; name: string }
  | { type: 'tool.finished'; callId: string; name: string; ok: boolean; code?: string; ms: number }
  /** The model called another agent; it runs as a sub-run (its own run row, parentRunId set). */
  | { type: 'agent.started'; callId: string; name: string; agent: string }
  | { type: 'agent.finished'; callId: string; name: string; agent: string; status: RunStatus; runId: number | null; ms: number }
  /** A surfaced call result for the client to render (after its tool.finished / agent.finished). */
  | ({ type: 'artifact' } & Artifact)
  | {
      type: 'run.completed';
      runId: number | null;
      status: RunStatus;
      output: unknown;
      failReason?: string;
      usage: { promptTokens: number; completionTokens: number; provider: string | null; model: string | null };
      ms: number;
    }
  | { type: 'error'; code: string; message: string };

export interface RunEmitter {
  emit(event: RunEvent): void;
}

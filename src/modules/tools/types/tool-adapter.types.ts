import type { ToolWithProvider } from './tool-records.types.js';
import type { ToolCallContext, VortexToolErrorCode } from './tool-call.types.js';

/** Outcome of one adapter attempt; the executor applies retry policy and result validation. */
export type AdapterAttempt =
  | { kind: 'success'; result: unknown; bytes: number }
  | { kind: 'retryable'; code: VortexToolErrorCode; message: string; status?: number }
  | { kind: 'final'; code: string; origin: 'vortex' | 'provider'; message: string; status?: number };

export interface AdapterCall {
  tool: ToolWithProvider;
  /** Already validated against the tool's args schema. */
  args: unknown;
  ctx: ToolCallContext;
  /** Stable across the retry, so providers can dedupe. */
  callId: string;
  timeoutMs: number;
}

/**
 * One adapter per provider kind (http, builtin, mcp, rest, agent). Adapters only
 * change HOW a tool is invoked; access checks, args/result validation, retries,
 * size limits and logging are the executor's and identical for every kind.
 */
export interface ToolAdapter {
  readonly kind: 'http' | 'builtin' | 'mcp' | 'rest' | 'agent';
  invoke(call: AdapterCall): Promise<AdapterAttempt>;
}

/** Who a tool call is for. Built by Vortex from the authenticated caller, never by the model. */
export interface ToolCallContext {
  /** Calling client (database id + key). Must be allowed to use the tool (AccessPolicy). */
  clientId: number;
  clientKey: string;
  /** Opaque end-user id in the caller's namespace, sent to the provider in X-Vortex-Subject. */
  subject: string;
  /** Set when the call belongs to a run (Phase 2+). */
  runId?: number;
  /** Absolute deadline (epoch ms). Each attempt's timeout is capped by it. */
  deadline?: number;
  /** Caller went away: abort the HTTP call. */
  signal?: AbortSignal;
}

/** Vortex-side failure codes. Provider codes are passed through with origin 'provider'. */
export type VortexToolErrorCode =
  | 'TOOL_NOT_FOUND'
  | 'TOOL_DISABLED'
  | 'PROVIDER_DISABLED'
  | 'TOOL_FORBIDDEN'
  | 'KIND_UNSUPPORTED'
  | 'ARGS_INVALID'
  | 'SECRET_MISSING'
  | 'TIMEOUT'
  | 'NETWORK'
  | 'UPSTREAM_ERROR'
  | 'RESPONSE_TOO_LARGE'
  | 'BAD_RESPONSE'
  | 'RESULT_INVALID';

export interface ToolCallSuccess {
  ok: true;
  result: unknown;
  ms: number;
  bytes: number;
  attempts: number;
}

export interface ToolCallFailure {
  ok: false;
  /** VortexToolErrorCode when origin = 'vortex'; the provider's own code when origin = 'provider'. */
  code: string;
  origin: 'vortex' | 'provider';
  message: string;
  /** HTTP status from the provider, when there was a response. */
  status?: number;
  ms: number;
  attempts: number;
}

/** The executor never throws for tool problems; callers branch on `ok`. */
export type ToolCallResult = ToolCallSuccess | ToolCallFailure;

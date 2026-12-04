/** Signature scheme version, sent as `X-Vortex-Signature: v1=<hex>`. */
export const SIGNATURE_VERSION = 'v1';

export const VORTEX_HEADERS = {
  client: 'x-vortex-client',
  subject: 'x-vortex-subject',
  tool: 'x-vortex-tool',
  callId: 'x-vortex-call-id',
  runId: 'x-vortex-run-id',
  timestamp: 'x-vortex-timestamp',
  signature: 'x-vortex-signature',
} as const;

/** One attempt + one retry, only for 5xx / timeout / network errors (tools are read-only). */
export const MAX_ATTEMPTS = 2;
export const RETRY_DELAY_MS = 200;

/** Larger responses are rejected without being read fully. */
export const MAX_RESPONSE_BYTES = 1_000_000;

/** Stored JSON Schemas are capped so a definition can't bloat every run. */
export const MAX_SCHEMA_BYTES = 64_000;

/** Max validation errors reported per check. */
export const MAX_REPORTED_ERRORS = 10;

/**
 * Arg names that look like a user/tenant identity. Tools get the user from
 * the signed X-Vortex-Subject header, never from model-controlled args.
 */
export const FORBIDDEN_ARG_NAME = /^(subject|user_?id|userid|client(_?key)?|tenant(_?id)?|account_?id)$/i;

/** '<client>' or '<client>-<name>'; the owner client is the part before the first '-'. */
export const PROVIDER_KEY_PATTERN = /^[a-z][a-z0-9]{1,31}(-[a-z0-9]+){0,3}$/;
/** '<provider>.<name>[.<name>]', e.g. 'mailmole.threads.get'. */
export const TOOL_KEY_PATTERN = /^[a-z][a-z0-9]{1,31}(-[a-z0-9]+){0,3}(\.[a-z][a-zA-Z0-9_-]{0,47}){1,3}$/;
export const TOOL_NAME_PATTERN = /^[a-z][a-zA-Z0-9_-]{0,47}(\.[a-z][a-zA-Z0-9_-]{0,47}){0,2}$/;
export const TOOL_PATH_PATTERN = /^\/[A-Za-z0-9._~/-]{0,200}$/;

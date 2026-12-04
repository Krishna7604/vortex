import { LlmAbortedError, LlmError } from '../llm.errors.js';

/** Timeout + optional caller abort combined into one signal. */
export function callSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  return signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), signal]) : AbortSignal.timeout(timeoutMs);
}

/** Maps fetch/stream failures; a caller abort is reported as LlmAbortedError (never retried). */
export function mapFetchError(e: unknown, timeoutMs: number, signal?: AbortSignal): LlmError {
  if (signal?.aborted) return new LlmAbortedError();
  const err = e as { name?: string; message?: string };
  if (err.name === 'TimeoutError') return new LlmError(`timeout after ${timeoutMs} ms`);
  return new LlmError(`request failed: ${err.message ?? 'network error'}`);
}

/** POST JSON and return the raw Response (2xx only); errors carry ≤ 200 chars of body. */
export async function postRaw(url: string, headers: Record<string, string>, body: unknown, timeoutMs: number, signal?: AbortSignal): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: callSignal(timeoutMs, signal),
    });
  } catch (e) {
    throw mapFetchError(e, timeoutMs, signal);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new LlmError(`HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`);
  }
  return res;
}

/** POST JSON with a timeout; maps transport/HTTP failures to LlmError without leaking response bodies beyond 200 chars. */
export async function postJson(url: string, headers: Record<string, string>, body: unknown, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
  const res = await postRaw(url, headers, body, timeoutMs, signal);
  try {
    return await res.json();
  } catch {
    throw new LlmError('response is not JSON');
  }
}

/** Reads a streaming body chunk by chunk, mapping aborts/timeouts. */
export async function readChunks(res: Response, onChunk: (chunk: Uint8Array) => void, timeoutMs: number, signal?: AbortSignal): Promise<void> {
  if (!res.body) throw new LlmError('empty stream');
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      onChunk(value);
    }
  } catch (e) {
    throw mapFetchError(e, timeoutMs, signal);
  }
}

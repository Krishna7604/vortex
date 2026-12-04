import { Injectable } from '@nestjs/common';
import { SecretsService } from '../../secrets/secrets.service.js';
import { signToolRequest } from '../tool-signature.js';
import { MAX_RESPONSE_BYTES, VORTEX_HEADERS } from '../constants/tools.constants.js';
import type { AdapterAttempt, AdapterCall, ToolAdapter } from '../types/tool-adapter.types.js';

// kind 'http': a provider implementing the Vortex tool contract (docs/tool-contract.md).
@Injectable()
export class HttpToolAdapter implements ToolAdapter {
  readonly kind = 'http' as const;

  constructor(private readonly secrets: SecretsService) {}

  async invoke({ tool, args, ctx, callId, timeoutMs }: AdapterCall): Promise<AdapterAttempt> {
    const secret = await this.secrets.resolve(tool.provider.secretRef, tool.provider.ownerClientId);
    if (!secret) {
      return { kind: 'final', code: 'SECRET_MISSING', origin: 'vortex', message: `Secret ${tool.provider.secretRef ?? '(none)'} is not available` };
    }

    // fetch sends the string as UTF-8, so `body` is byte-identical to what the signature hashes.
    const bodyText = JSON.stringify(args);
    const body = Buffer.from(bodyText, 'utf8');
    const timestamp = Math.floor(Date.now() / 1000);
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json',
      [VORTEX_HEADERS.client]: ctx.clientKey,
      [VORTEX_HEADERS.subject]: ctx.subject,
      [VORTEX_HEADERS.tool]: tool.key,
      [VORTEX_HEADERS.callId]: callId,
      [VORTEX_HEADERS.timestamp]: String(timestamp),
      [VORTEX_HEADERS.signature]: signToolRequest({
        secret,
        timestamp,
        callId,
        client: ctx.clientKey,
        subject: ctx.subject,
        toolKey: tool.key,
        body,
      }),
    };
    if (ctx.runId !== undefined) headers[VORTEX_HEADERS.runId] = String(ctx.runId);

    let res: Response;
    try {
      res = await fetch(`${tool.provider.baseUrl.replace(/\/+$/, '')}${tool.path}`, {
        method: 'POST',
        headers,
        body: bodyText,
        // A redirect would resend the signed request somewhere else.
        redirect: 'error',
        signal: ctx.signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), ctx.signal]) : AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const err = e as { name?: string; message?: string };
      if (err.name === 'TimeoutError' || err.name === 'AbortError') {
        return { kind: 'retryable', code: 'TIMEOUT', message: `No response within ${timeoutMs} ms` };
      }
      return { kind: 'retryable', code: 'NETWORK', message: err.message ?? 'Network error' };
    }

    let text: string;
    let bytes: number;
    try {
      ({ text, bytes } = await readLimited(res, MAX_RESPONSE_BYTES));
    } catch (e) {
      if (e instanceof TooLargeError) {
        return { kind: 'final', code: 'RESPONSE_TOO_LARGE', origin: 'vortex', message: `Response over ${MAX_RESPONSE_BYTES} bytes`, status: res.status };
      }
      const err = e as { name?: string };
      if (err.name === 'TimeoutError' || err.name === 'AbortError') {
        return { kind: 'retryable', code: 'TIMEOUT', message: `Response not complete within ${timeoutMs} ms`, status: res.status };
      }
      return { kind: 'retryable', code: 'NETWORK', message: 'Response body could not be read', status: res.status };
    }

    if (res.status >= 500) {
      return { kind: 'retryable', code: 'UPSTREAM_ERROR', message: `Provider returned HTTP ${res.status}`, status: res.status };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { kind: 'final', code: 'BAD_RESPONSE', origin: 'vortex', message: 'Response is not JSON', status: res.status };
    }

    if (res.status >= 400) {
      const error = (parsed as { error?: { code?: unknown; message?: unknown } } | null)?.error;
      return {
        kind: 'final',
        code: typeof error?.code === 'string' ? error.code : `HTTP_${res.status}`,
        origin: 'provider',
        message: typeof error?.message === 'string' ? error.message : `Provider returned HTTP ${res.status}`,
        status: res.status,
      };
    }

    if (res.status < 200 || res.status >= 300 || typeof parsed !== 'object' || parsed === null || !('result' in parsed)) {
      return { kind: 'final', code: 'BAD_RESPONSE', origin: 'vortex', message: 'Expected { "result": ... }', status: res.status };
    }
    return { kind: 'success', result: (parsed as { result: unknown }).result, bytes };
  }
}

class TooLargeError extends Error {}

/** Reads the body as UTF-8, aborting as soon as it exceeds `limit` bytes. */
async function readLimited(res: Response, limit: number): Promise<{ text: string; bytes: number }> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    await res.body?.cancel();
    throw new TooLargeError();
  }
  if (!res.body) return { text: '', bytes: 0 };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > limit) {
      await reader.cancel();
      throw new TooLargeError();
    }
    chunks.push(value);
  }
  return { text: Buffer.concat(chunks).toString('utf8'), bytes };
}

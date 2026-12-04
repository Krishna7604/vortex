import { createHash, timingSafeEqual } from 'node:crypto';
import { BEARER_PREFIX } from './constants/auth.constants.js';

/** sha256 hex of an API key. Only hashes are kept in config, never keys. */
export function hashKey(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex');
}

/** Constant-time compare of two sha256 hex digests. False on any malformed input. */
export function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== 64 || b.length !== 64) return false;
  const ab = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  // Buffer.from silently drops non-hex characters, so check decoded lengths too.
  if (ab.length !== 32 || bb.length !== 32) return false;
  return timingSafeEqual(ab, bb);
}

/** The token from `Authorization: Bearer <token>`, or null. */
export function bearerToken(header: string | string[] | undefined): string | null {
  if (typeof header !== 'string' || !header.startsWith(BEARER_PREFIX)) return null;
  const token = header.slice(BEARER_PREFIX.length).trim();
  return token.length > 0 ? token : null;
}

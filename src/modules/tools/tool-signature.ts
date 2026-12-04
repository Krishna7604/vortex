import { createHash, createHmac } from 'node:crypto';
import { SIGNATURE_VERSION } from './constants/tools.constants.js';
import type { SignatureInput } from './types/tool-signature.types.js';

// Spec: docs/tool-contract.md. Providers implement the same canonical string;
// both sides test against the published test vector.
//
// The signature binds the tool key (not the URL path, which proxies may
// rewrite), the client, the subject, and a hash of the exact body bytes, so a
// signed call can't be replayed against another tool, client or user, or have
// its args altered.
export function canonicalString(input: Omit<SignatureInput, 'secret'>): string {
  const bodyHash = createHash('sha256').update(input.body).digest('hex');
  return [SIGNATURE_VERSION, String(input.timestamp), input.callId, input.client, input.subject, input.toolKey, bodyHash].join(
    '\n',
  );
}

/** Value for the X-Vortex-Signature header: `v1=<hex>`. */
export function signToolRequest(input: SignatureInput): string {
  const { secret, ...rest } = input;
  const mac = createHmac('sha256', secret).update(canonicalString(rest), 'utf8').digest('hex');
  return `${SIGNATURE_VERSION}=${mac}`;
}

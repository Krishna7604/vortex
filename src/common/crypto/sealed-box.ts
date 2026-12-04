import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

// AES-256-GCM with associated data (AAD). The AAD names where a value belongs (e.g. "<owner>:<name>"
// for a secret, "<sessionId>:<seq>" for a transcript event): a row copied elsewhere won't decrypt.
// Used for client secrets and session transcripts, both keyed by SECRETS_ENCRYPTION_KEY.

const CIPHER = 'aes-256-gcm';
const IV_BYTES = 12;

/** Base64 columns as stored in the database. */
export interface Sealed {
  ciphertext: string;
  iv: string;
  tag: string;
}

export function seal(key: Buffer, plaintext: string, aad: string): Sealed {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(CIPHER, key, iv);
  cipher.setAAD(Buffer.from(aad));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return { ciphertext: ciphertext.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
}

/** Plaintext, or null when the key is wrong, the AAD doesn't match, or the row was tampered with. */
export function open(key: Buffer, sealed: Sealed, aad: string): string | null {
  try {
    const decipher = createDecipheriv(CIPHER, key, Buffer.from(sealed.iv, 'base64'));
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

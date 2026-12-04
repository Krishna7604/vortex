import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { decodeKey } from '../../../common/config/env.schema.js';
import { open, seal, type Sealed } from '../../../common/crypto/sealed-box.js';

// Transcript payloads at rest: AES-256-GCM with SECRETS_ENCRYPTION_KEY, AAD "<sessionId>:<seq>"
// (an event copied to another session or position won't decrypt). No key → sessions are disabled.
@Injectable()
export class TranscriptCipher {
  private readonly key: Buffer | null;

  constructor(config: ConfigService) {
    const raw = config.get<string>('SECRETS_ENCRYPTION_KEY');
    this.key = raw ? decodeKey(raw) : null;
  }

  get enabled(): boolean {
    return this.key !== null;
  }

  seal(sessionId: string, seq: number, payload: Record<string, unknown>): Sealed {
    if (!this.key) throw new Error('SECRETS_ENCRYPTION_KEY is not configured');
    return seal(this.key, JSON.stringify(payload), `${sessionId}:${seq}`);
  }

  /** The payload, or null if it can't be decrypted (key changed, row tampered with or moved). */
  open(sessionId: string, seq: number, row: Sealed): Record<string, unknown> | null {
    if (!this.key) return null;
    const text = open(this.key, row, `${sessionId}:${seq}`);
    return text === null ? null : (JSON.parse(text) as Record<string, unknown>);
  }
}

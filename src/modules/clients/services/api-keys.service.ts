import { randomBytes } from 'node:crypto';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ClientsRepository } from '../clients.repository.js';
import { hashKey } from '../../../common/auth/key-hash.js';
import { KEY_CACHE_MAX_ENTRIES, KEY_CACHE_TTL_MS, LAST_USED_THROTTLE_MS } from '../constants/clients.constants.js';
import type { IssuedKey, KeyScope, ResolvedKey } from '../types/clients.types.js';

// Client API keys: issue (plaintext returned once), resolve (DB + short cache),
// revoke. Only sha256 hashes are stored. Keys are looked up by hash equality:
// an attacker can't steer that lookup without a sha256 preimage, so no
// constant-time scan is needed (unlike the old env list).
@Injectable()
export class ApiKeysService {
  private readonly logger = new Logger(ApiKeysService.name);
  private readonly cache = new Map<string, { at: number; value: ResolvedKey | null }>();

  constructor(private readonly repo: ClientsRepository) {}

  /** Key format: vx_<prefix>_<secret>. The prefix identifies the key in lists and revocation. */
  async issue(clientId: number, scopes: KeyScope[], opts: { label?: string; expiresAt?: Date } = {}): Promise<IssuedKey> {
    const prefix = randomBytes(5).toString('hex');
    const key = `vx_${prefix}_${randomBytes(32).toString('base64url')}`;
    const row = await this.repo.insertKey({
      clientId,
      prefix,
      hash: hashKey(key),
      scopes: [...new Set(scopes)],
      label: opts.label ?? null,
      expiresAt: opts.expiresAt ?? null,
    });
    return { key, prefix: row.prefix, scopes: row.scopes, expiresAt: row.expiresAt };
  }

  /** The key's record if it exists, else null. Validity (revoked/expired/suspended) is the caller's check. */
  async resolve(token: string): Promise<ResolvedKey | null> {
    const hash = hashKey(token);
    const now = Date.now();
    const hit = this.cache.get(hash);
    if (hit && now - hit.at < KEY_CACHE_TTL_MS) return hit.value;

    const row = await this.repo.findKeyByHash(hash);
    const value: ResolvedKey | null = row
      ? {
          keyId: row.id,
          prefix: row.prefix,
          scopes: row.scopes,
          expiresAt: row.expiresAt,
          revokedAt: row.revokedAt,
          lastUsedAt: row.lastUsedAt,
          client: { id: row.client.id, key: row.client.key, status: row.client.status },
        }
      : null;
    // Bounded cache (also caches misses, so random keys can't hammer the DB).
    if (this.cache.size >= KEY_CACHE_MAX_ENTRIES) this.cache.clear();
    this.cache.set(hash, { at: now, value });
    return value;
  }

  /** Records use without a write per request. */
  touch(resolved: ResolvedKey): void {
    const last = resolved.lastUsedAt?.getTime() ?? 0;
    if (Date.now() - last < LAST_USED_THROTTLE_MS) return;
    resolved.lastUsedAt = new Date();
    this.repo.touchKey(resolved.keyId).catch((e: unknown) => this.logger.warn(`last_used_at update failed: ${String(e)}`));
  }

  async revoke(prefix: string): Promise<void> {
    const row = await this.repo.findKeyByPrefix(prefix);
    if (!row) throw new NotFoundException({ code: 'KEY_NOT_FOUND', message: `No key "${prefix}"` });
    await this.repo.revokeKey(row.id);
    // Immediate in this process; other instances within KEY_CACHE_TTL_MS.
    this.cache.delete(row.hash);
  }

  /** Drop cached entries for a client (status change). */
  forgetClient(clientId: number): void {
    for (const [hash, entry] of this.cache) if (entry.value?.client.id === clientId) this.cache.delete(hash);
  }
}

import type { clientApiKeys, clients } from '../../database/schema.js';

export type Client = typeof clients.$inferSelect;
export type ApiKeyRow = typeof clientApiKeys.$inferSelect;
export type KeyScope = 'run' | 'manage';

/** What a valid API key resolves to (cached). */
export interface ResolvedKey {
  keyId: number;
  prefix: string;
  scopes: KeyScope[];
  expiresAt: Date | null;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  client: { id: number; key: string; status: 'ACTIVE' | 'SUSPENDED' };
}

/** A newly issued key: the only time the plaintext exists. */
export interface IssuedKey {
  key: string;
  prefix: string;
  scopes: KeyScope[];
  expiresAt: Date | null;
}

import { z } from 'zod';
import { DEFAULT_JSON_BODY_LIMIT, DEFAULT_PORT, KEY_HASH_PATTERN } from './constants/config.constants.js';

// Clients and their API keys live in the database (modules/clients), not here.
// Env holds only process-level settings and the bootstrap admin key.
//
// .loose(): unknown variables pass through unchanged. @nestjs/config only
// copies the validated object into process.env, so stripping unknown keys
// would hide env vars Vortex reads by name at runtime (secret_ref 'env:NAME').
export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(DEFAULT_PORT),
    DATABASE_URL: z
      .string({ error: 'DATABASE_URL is required' })
      .regex(/^postgres(ql)?:\/\//, 'DATABASE_URL must be a postgres:// or postgresql:// URL'),
    ADMIN_KEY_HASH: z
      .string()
      .transform((s) => s.trim().toLowerCase())
      .pipe(z.string().regex(KEY_HASH_PATTERN, 'ADMIN_KEY_HASH must be a 64-char sha256 hex'))
      .optional(),
    // 32-byte key for client secrets stored in the database (64 hex chars or base64).
    // Unset: 'db:' secrets are disabled. Changing it makes stored secrets unreadable.
    SECRETS_ENCRYPTION_KEY: z
      .string()
      .refine((s) => decodeKey(s) !== null, 'SECRETS_ENCRYPTION_KEY must be 32 bytes as 64 hex chars or base64')
      .optional(),
    JSON_BODY_LIMIT: z.string().default(DEFAULT_JSON_BODY_LIMIT),
  })
  .loose();

export type Env = z.output<typeof envSchema>;

/** 32 raw bytes from hex or base64, or null. */
export function decodeKey(s: string): Buffer | null {
  const t = s.trim();
  if (/^[0-9a-fA-F]{64}$/.test(t)) return Buffer.from(t, 'hex');
  if (/^[A-Za-z0-9+/_-]{43,44}={0,2}$/.test(t)) {
    const b = Buffer.from(t, t.includes('-') || t.includes('_') ? 'base64url' : 'base64');
    if (b.length === 32) return b;
  }
  return null;
}

/** ConfigModule `validate` hook: fails boot with every problem listed. */
export function validateEnv(raw: Record<string, unknown>): Env {
  // Empty strings from .env ("ADMIN_KEY_HASH=") mean "unset".
  const cleaned = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== ''));
  const result = envSchema.safeParse(cleaned);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `  - ${i.path.join('.') || 'env'}: ${i.message}`);
    throw new Error(`Invalid environment:\n${problems.join('\n')}`);
  }
  return result.data;
}

import { randomBytes } from 'node:crypto';
import { decodeKey, validateEnv } from '../env.schema.js';

const HASH_A = 'a'.repeat(64);
const base = { DATABASE_URL: 'postgresql://u:p@localhost:5435/vortex' };

describe('validateEnv', () => {
  it('applies defaults', () => {
    const env = validateEnv(base);
    expect(env.PORT).toBe(3200);
    expect(env.NODE_ENV).toBe('development');
    expect(env.ADMIN_KEY_HASH).toBeUndefined();
    expect(env.SECRETS_ENCRYPTION_KEY).toBeUndefined();
  });

  it('treats empty strings as unset', () => {
    expect(validateEnv({ ...base, ADMIN_KEY_HASH: '', SECRETS_ENCRYPTION_KEY: '' }).ADMIN_KEY_HASH).toBeUndefined();
  });

  it('requires a postgres DATABASE_URL', () => {
    expect(() => validateEnv({})).toThrow('DATABASE_URL');
    expect(() => validateEnv({ DATABASE_URL: 'mysql://x' })).toThrow('postgres');
  });

  it('validates ADMIN_KEY_HASH', () => {
    expect(validateEnv({ ...base, ADMIN_KEY_HASH: HASH_A.toUpperCase() }).ADMIN_KEY_HASH).toBe(HASH_A);
    expect(() => validateEnv({ ...base, ADMIN_KEY_HASH: 'nope' })).toThrow('ADMIN_KEY_HASH');
  });

  it('validates SECRETS_ENCRYPTION_KEY (hex, base64, base64url; 32 bytes only)', () => {
    const raw = randomBytes(32);
    for (const s of [raw.toString('hex'), raw.toString('base64'), raw.toString('base64url')]) {
      expect(validateEnv({ ...base, SECRETS_ENCRYPTION_KEY: s }).SECRETS_ENCRYPTION_KEY).toBe(s);
      expect(decodeKey(s)?.equals(raw)).toBe(true);
    }
    expect(() => validateEnv({ ...base, SECRETS_ENCRYPTION_KEY: randomBytes(16).toString('hex') })).toThrow('SECRETS_ENCRYPTION_KEY');
  });

  it('keeps unknown variables (secret_ref env:NAME is read by name at runtime)', () => {
    expect(validateEnv({ ...base, TOOLS_SECRET_MAILMOLE: 's3cret' }).TOOLS_SECRET_MAILMOLE).toBe('s3cret');
  });

  it('lists every problem at once', () => {
    expect(() => validateEnv({ PORT: '0', ADMIN_KEY_HASH: 'x' })).toThrow(/DATABASE_URL[\s\S]*PORT|PORT[\s\S]*DATABASE_URL/);
  });
});

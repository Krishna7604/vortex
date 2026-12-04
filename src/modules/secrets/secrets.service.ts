import { Inject, Injectable, UnprocessableEntityException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq } from 'drizzle-orm';
import { DRIZZLE } from '../database/constants/database.constants.js';
import type { Database } from '../database/types/database.types.js';
import { secrets } from '../database/schema.js';
import { decodeKey } from '../../common/config/env.schema.js';
import { open, seal } from '../../common/crypto/sealed-box.js';
import { ENV_VAR_PATTERN, MAX_SECRET_BYTES, MIN_SECRET_BYTES, SECRET_NAME_PATTERN } from './constants/secrets.constants.js';

export type SecretRef = { kind: 'env'; name: string } | { kind: 'db'; name: string };

// Secrets referenced by tool providers (secret_ref):
//   env:NAME  → process env (platform admin only; needs a Vortex restart to change)
//   db:name   → stored per owner client, AES-256-GCM with SECRETS_ENCRYPTION_KEY,
//               set through the API, never returned by any API.
@Injectable()
export class SecretsService {
  private readonly key: Buffer | null;

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly config: ConfigService,
  ) {
    const raw = this.config.get<string>('SECRETS_ENCRYPTION_KEY');
    this.key = raw ? decodeKey(raw) : null;
  }

  get dbSecretsEnabled(): boolean {
    return this.key !== null;
  }

  /** Parses 'env:NAME' / 'db:name'; null when malformed. */
  static parseRef(ref: string): SecretRef | null {
    const sep = ref.indexOf(':');
    const kind = ref.slice(0, sep);
    const name = ref.slice(sep + 1);
    if (kind === 'env' && ENV_VAR_PATTERN.test(name)) return { kind, name };
    if (kind === 'db' && SECRET_NAME_PATTERN.test(name)) return { kind, name };
    return null;
  }

  async put(ownerClientId: number, name: string, value: string): Promise<{ name: string; updatedAt: Date }> {
    const problems: string[] = [];
    if (!this.key) problems.push('secrets: SECRETS_ENCRYPTION_KEY is not configured on this Vortex');
    if (!SECRET_NAME_PATTERN.test(name)) problems.push('name: lowercase letters/digits/"-", starting with a letter');
    const bytes = Buffer.byteLength(value);
    if (bytes < MIN_SECRET_BYTES || bytes > MAX_SECRET_BYTES) problems.push(`value: must be ${MIN_SECRET_BYTES}–${MAX_SECRET_BYTES} bytes`);
    if (problems.length) throw new UnprocessableEntityException({ code: 'DEFINITION_INVALID', message: problems });

    // Bound to its owner and name: a row copied to another owner/name won't decrypt.
    const row = { ownerClientId, name, ...seal(this.key!, value, `${ownerClientId}:${name}`) };
    const [saved] = await this.db
      .insert(secrets)
      .values(row)
      .onConflictDoUpdate({ target: [secrets.ownerClientId, secrets.name], set: { ...row, updatedAt: new Date() } })
      .returning({ name: secrets.name, updatedAt: secrets.updatedAt });
    return saved;
  }

  async listNames(ownerClientId: number): Promise<{ name: string; updatedAt: Date }[]> {
    return this.db
      .select({ name: secrets.name, updatedAt: secrets.updatedAt })
      .from(secrets)
      .where(eq(secrets.ownerClientId, ownerClientId))
      .orderBy(secrets.name);
  }

  async exists(ownerClientId: number, name: string): Promise<boolean> {
    return (await this.db.$count(secrets, and(eq(secrets.ownerClientId, ownerClientId), eq(secrets.name, name)))) > 0;
  }

  /** Value of an env var secret (platform-level), or undefined. */
  envValue(name: string): string | undefined {
    return this.config.get<string>(name) || undefined;
  }

  /** Plaintext for a provider's secret_ref, or null if missing/unreadable. Never logged. */
  async resolve(ref: string | null, ownerClientId: number): Promise<string | null> {
    const parsed = ref ? SecretsService.parseRef(ref) : null;
    if (!parsed) return null;
    if (parsed.kind === 'env') return this.envValue(parsed.name) ?? null;
    if (!this.key) return null;
    const row = await this.db.query.secrets.findFirst({
      where: and(eq(secrets.ownerClientId, ownerClientId), eq(secrets.name, parsed.name)),
    });
    if (!row) return null;
    // null: wrong SECRETS_ENCRYPTION_KEY or tampered row, treated as missing.
    return open(this.key, row, `${ownerClientId}:${parsed.name}`);
  }
}

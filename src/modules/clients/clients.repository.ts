import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DRIZZLE } from '../database/constants/database.constants.js';
import type { Database } from '../database/types/database.types.js';
import { clientApiKeys, clients } from '../database/schema.js';
import type { ApiKeyRow, Client, KeyScope } from './types/clients.types.js';

@Injectable()
export class ClientsRepository {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  findByKey(key: string): Promise<Client | undefined> {
    return this.db.query.clients.findFirst({ where: eq(clients.key, key) });
  }

  list(): Promise<Client[]> {
    return this.db.query.clients.findMany({ orderBy: clients.key });
  }

  async upsert(values: { key: string; name: string; status: 'ACTIVE' | 'SUSPENDED' }): Promise<Client> {
    const [row] = await this.db
      .insert(clients)
      .values(values)
      .onConflictDoUpdate({ target: clients.key, set: { name: values.name, status: values.status, updatedAt: new Date() } })
      .returning();
    return row;
  }

  findKeyByHash(hash: string) {
    return this.db.query.clientApiKeys.findFirst({
      where: eq(clientApiKeys.hash, hash),
      with: { client: true },
    });
  }

  findKeyByPrefix(prefix: string): Promise<ApiKeyRow | undefined> {
    return this.db.query.clientApiKeys.findFirst({ where: eq(clientApiKeys.prefix, prefix) });
  }

  listKeys(clientId: number): Promise<ApiKeyRow[]> {
    return this.db.query.clientApiKeys.findMany({ where: eq(clientApiKeys.clientId, clientId), orderBy: clientApiKeys.createdAt });
  }

  async insertKey(values: {
    clientId: number;
    prefix: string;
    hash: string;
    scopes: KeyScope[];
    label: string | null;
    expiresAt: Date | null;
  }): Promise<ApiKeyRow> {
    const [row] = await this.db.insert(clientApiKeys).values(values).returning();
    return row;
  }

  async revokeKey(id: number): Promise<void> {
    await this.db.update(clientApiKeys).set({ revokedAt: new Date() }).where(eq(clientApiKeys.id, id));
  }

  async touchKey(id: number): Promise<void> {
    await this.db.update(clientApiKeys).set({ lastUsedAt: new Date() }).where(eq(clientApiKeys.id, id));
  }
}

import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { DRIZZLE } from '../database/constants/database.constants.js';
import type { Database } from '../database/types/database.types.js';
import type { DbExecutor } from '../database/types/db-executor.types.js';
import { toolProviders, tools } from '../database/schema.js';
import type { NewProvider, NewTool, Provider, ProviderWithOwner, Tool, ToolWithProvider } from './types/tool-records.types.js';

// Providers/tools persistence, query builder only. Write methods accept a
// transaction (`exec`) so manifest apply can be all-or-nothing.
@Injectable()
export class ToolsRepository {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
    return this.db.transaction(fn);
  }

  findTool(key: string): Promise<ToolWithProvider | undefined> {
    return this.db.query.tools.findFirst({
      where: eq(tools.key, key),
      with: { provider: { with: { owner: true } } },
    });
  }

  findProvider(key: string): Promise<ProviderWithOwner | undefined> {
    return this.db.query.toolProviders.findFirst({ where: eq(toolProviders.key, key), with: { owner: true } });
  }

  listProviders(ownerClientId?: number): Promise<ProviderWithOwner[]> {
    return this.db.query.toolProviders.findMany({
      where: ownerClientId === undefined ? undefined : eq(toolProviders.ownerClientId, ownerClientId),
      with: { owner: true },
      orderBy: toolProviders.key,
    });
  }

  listTools(filter: { providerIds?: number[] } = {}): Promise<ToolWithProvider[]> {
    if (filter.providerIds && filter.providerIds.length === 0) return Promise.resolve([]);
    return this.db.query.tools.findMany({
      where: filter.providerIds ? inArray(tools.providerId, filter.providerIds) : undefined,
      with: { provider: { with: { owner: true } } },
      orderBy: tools.key,
    });
  }

  /** Enabled tools of enabled providers owned by the client (catalog). */
  async usableToolsOf(clientId: number): Promise<ToolWithProvider[]> {
    const providers = await this.db.query.toolProviders.findMany({
      where: and(eq(toolProviders.ownerClientId, clientId), eq(toolProviders.enabled, true)),
      columns: { id: true },
    });
    if (providers.length === 0) return [];
    return this.db.query.tools.findMany({
      where: and(inArray(tools.providerId, providers.map((p) => p.id)), eq(tools.enabled, true)),
      with: { provider: { with: { owner: true } } },
      orderBy: tools.key,
    });
  }

  async upsertProvider(values: NewProvider, exec: DbExecutor = this.db): Promise<Provider> {
    const { key: _key, ...changes } = values; // key is the conflict target, never updated
    const [row] = await exec
      .insert(toolProviders)
      .values(values)
      .onConflictDoUpdate({ target: toolProviders.key, set: { ...changes, updatedAt: new Date() } })
      .returning();
    return row;
  }

  async upsertTool(values: NewTool, exec: DbExecutor = this.db): Promise<Tool> {
    const { key: _key, ...changes } = values; // key is the conflict target, never updated
    const [row] = await exec
      .insert(tools)
      .values(values)
      .onConflictDoUpdate({ target: tools.key, set: { ...changes, updatedAt: new Date() } })
      .returning();
    return row;
  }
}

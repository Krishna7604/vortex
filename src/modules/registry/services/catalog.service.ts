import { Inject, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { DRIZZLE } from '../../database/constants/database.constants.js';
import type { Database } from '../../database/types/database.types.js';
import { agents } from '../../database/schema.js';
import { ToolsRepository } from '../../tools/tools.repository.js';
import { AccessPolicy } from '../../tools/services/access-policy.service.js';

export interface Catalog {
  client: string;
  tools: { key: string; description: string; scope: 'user' | 'service'; argsSchema: unknown; resultSchema: unknown }[];
  agents: { key: string; description: string; outputMode: 'JSON' | 'TEXT' }[];
}

// What the calling app may use right now: enabled tools it can access and its
// enabled agents, with schemas. Answers "what can I call?" without reading docs.
@Injectable()
export class CatalogService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly tools: ToolsRepository,
    private readonly access: AccessPolicy,
  ) {}

  async forClient(client: { id: number; key: string }): Promise<Catalog> {
    const usable = (await this.tools.usableToolsOf(client.id)).filter((t) => this.access.canUseTool(client.id, t));
    const ownAgents = await this.db.query.agents.findMany({
      where: and(eq(agents.ownerClientId, client.id), eq(agents.enabled, true)),
      columns: { key: true, description: true, outputMode: true },
      orderBy: agents.key,
    });
    return {
      client: client.key,
      tools: usable.map((t) => ({ key: t.key, description: t.description, scope: t.scope, argsSchema: t.argsSchema, resultSchema: t.resultSchema })),
      agents: ownAgents,
    };
  }
}

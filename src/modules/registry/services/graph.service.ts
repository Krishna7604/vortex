import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { eq, inArray } from 'drizzle-orm';
import { DRIZZLE } from '../../database/constants/database.constants.js';
import type { Database } from '../../database/types/database.types.js';
import { agents, toolProviders, tools } from '../../database/schema.js';
import { ClientsService } from '../../clients/services/clients.service.js';
import { buildGraph, focusGraph, nodeId } from '../../agents/definition/definition-graph.js';
import { ownerOfAgentKey } from '../../agents/services/agents.service.js';
import type { DefinitionGraph, GraphSource } from '../../agents/types/graph.types.js';
import type { Actor } from '../types/registry.types.js';

export interface GraphQuery {
  /** Admin only: one client's namespace (default: every client). */
  client?: string;
  agent?: string;
  tool?: string;
}

// The definition graph (agents → inputs/tools/agents, tools → providers) for editors. Apps see
// their own namespace only; anything outside it they reference appears as an `external` stub.
// Built from current definitions: no content, no secrets, no URLs.
@Injectable()
export class GraphService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly clients: ClientsService,
  ) {}

  async graph(actor: Actor, q: GraphQuery = {}): Promise<DefinitionGraph> {
    let ownerId: number | undefined;
    if (actor.kind === 'client') ownerId = actor.clientId;
    else if (q.client) {
      const c = await this.clients.find(q.client);
      if (!c) throw new NotFoundException({ code: 'CLIENT_NOT_FOUND', message: `No client "${q.client}"` });
      ownerId = c.id;
    }
    const graph = buildGraph(await this.load(ownerId));
    if (!q.agent && !q.tool) return graph;
    const focus = q.agent ? nodeId.agent(q.agent) : nodeId.tool(q.tool!);
    const focused = focusGraph(graph, focus);
    // Unknown, or another client's (stubs aren't a focus): same 404 either way.
    const node = graph.nodes.find((n) => n.id === focus);
    if (!focused || !node || 'external' in node) {
      throw new NotFoundException({ code: q.agent ? 'AGENT_NOT_FOUND' : 'TOOL_NOT_FOUND', message: `No ${q.agent ? 'agent' : 'tool'} "${q.agent ?? q.tool}"` });
    }
    return focused;
  }

  private async load(ownerId?: number): Promise<GraphSource> {
    const providerRows = await this.db.query.toolProviders.findMany({
      where: ownerId === undefined ? undefined : eq(toolProviders.ownerClientId, ownerId),
      columns: { id: true, key: true, kind: true, enabled: true },
      with: { owner: { columns: { key: true } } },
    });
    const toolRows = providerRows.length
      ? await this.db.query.tools.findMany({
          where: inArray(tools.providerId, providerRows.map((p) => p.id)),
          columns: { key: true, scope: true, enabled: true, description: true },
          with: { provider: { columns: { key: true }, with: { owner: { columns: { key: true } } } } },
        })
      : [];
    const agentRows = await this.db.query.agents.findMany({
      where: ownerId === undefined ? undefined : eq(agents.ownerClientId, ownerId),
      with: {
        inputs: { with: { tool: { columns: { key: true } } } },
        tools: { with: { tool: { columns: { key: true } } } },
        calls: { with: { child: { columns: { key: true } } } },
      },
    });
    return {
      providers: providerRows.map((p) => ({ key: p.key, owner: p.owner.key, kind: p.kind, enabled: p.enabled })),
      tools: toolRows.map((t) => ({ key: t.key, owner: t.provider.owner.key, provider: t.provider.key, scope: t.scope, enabled: t.enabled, description: t.description })),
      agents: agentRows.map((a) => ({
        key: a.key,
        owner: ownerOfAgentKey(a.key),
        kind: a.kind,
        outputMode: a.outputMode,
        delivery: a.delivery,
        enabled: a.enabled,
        revision: a.revision,
        description: a.description,
        inputs: a.inputs.map((i) => ({
          name: i.name,
          description: i.description,
          source: i.source,
          required: i.required,
          trust: i.trust,
          exposeToModel: i.exposeToModel,
          systemKey: i.systemKey,
          tool: i.tool?.key ?? null,
          argsMapping: (i.argsMapping as Record<string, unknown> | null) ?? null,
        })),
        tools: a.tools.map((t) => ({ tool: t.tool.key, exposeAs: t.exposeAs, maxCalls: t.maxCalls, surface: t.surface ?? null })),
        calls: a.calls.map((c) => ({ agent: c.child.key, exposeAs: c.exposeAs, maxCalls: c.maxCalls, surface: c.surface ?? null })),
      })),
    };
  }
}

import { Inject, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { DRIZZLE } from '../database/constants/database.constants.js';
import type { Database } from '../database/types/database.types.js';
import type { DbExecutor } from '../database/types/db-executor.types.js';
import { agentCalls, agentInputs, agentRevisions, agentTools, agents, tools } from '../database/schema.js';
import { SNAPSHOT_FIELD_DEFAULTS } from './constants/agents.constants.js';
import type { AgentDocument, AgentInfo, AgentRow, AgentWithInputs } from './types/agents.types.js';

@Injectable()
export class AgentsRepository {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
    return this.db.transaction(fn);
  }

  find(key: string): Promise<AgentRow | undefined> {
    return this.db.query.agents.findFirst({ where: eq(agents.key, key) });
  }

  /** Agent + inputs (+ each TOOL input's tool key) for the runtime. */
  findWithInputs(key: string): Promise<AgentWithInputs | undefined> {
    return this.db.query.agents.findFirst({
      where: eq(agents.key, key),
      with: {
        inputs: { with: { tool: { columns: { key: true } } } },
        tools: { with: { tool: { with: { provider: true } } } },
        calls: { with: { child: { with: { inputs: true } } } },
      },
    });
  }

  /** Validator view of an agent (agent calls). */
  async info(key: string): Promise<AgentInfo | undefined> {
    const a = await this.db.query.agents.findFirst({
      where: eq(agents.key, key),
      with: { inputs: true, calls: { with: { child: { columns: { key: true } } } } },
    });
    return (
      a && {
        key: a.key,
        kind: a.kind,
        ownerClientId: a.ownerClientId,
        enabled: a.enabled,
        description: a.description,
        inputs: a.inputs.map((i) => ({ name: i.name, source: i.source, schema: i.schema as Record<string, unknown>, required: i.required, description: i.description })),
        outputMode: a.outputMode,
        outputSchema: a.outputSchema as Record<string, unknown> | null,
        calls: a.calls.map((c) => c.child.key),
      }
    );
  }

  /** Keys of agents whose current definition calls `key`. */
  async callersOf(key: string): Promise<string[]> {
    const child = await this.db.query.agents.findFirst({
      where: eq(agents.key, key),
      columns: { id: true },
      with: { calledBy: { with: { agent: { columns: { key: true } } } } },
    });
    return child?.calledBy.map((c) => c.agent.key) ?? [];
  }

  listByOwner(ownerClientId?: number): Promise<AgentRow[]> {
    return this.db.query.agents.findMany({
      where: ownerClientId === undefined ? undefined : eq(agents.ownerClientId, ownerClientId),
      orderBy: agents.key,
    });
  }

  async snapshot(agentId: number, revision: number): Promise<AgentDocument | undefined> {
    const row = await this.db.query.agentRevisions.findFirst({
      where: and(eq(agentRevisions.agentId, agentId), eq(agentRevisions.revision, revision)),
    });
    return row && ({ ...SNAPSHOT_FIELD_DEFAULTS, ...(row.snapshot as AgentDocument) } as AgentDocument);
  }

  /** Writes a new revision: agent row, inputs (replaced), snapshot. Call inside a transaction. */
  async saveRevision(
    exec: DbExecutor,
    values: { key: string; ownerClientId: number; document: AgentDocument; createdBy: string },
  ): Promise<AgentRow> {
    const { key, ownerClientId, document: d, createdBy } = values;
    const existing = await exec.query.agents.findFirst({ where: eq(agents.key, key) });
    const revision = existing ? existing.revision + 1 : 1;
    const row = {
      key,
      ownerClientId,
      description: d.description,
      instructions: d.instructions,
      kind: d.kind,
      memory: d.memory,
      outputMode: d.outputMode,
      delivery: d.delivery,
      outputSchema: d.outputSchema,
      fallbackOutput: d.fallbackOutput,
      model: d.model,
      limits: d.limits,
      enabled: d.enabled,
      revision,
    };
    const [agent] = await exec
      .insert(agents)
      .values(row)
      .onConflictDoUpdate({ target: agents.key, set: { ...row, updatedAt: new Date() } })
      .returning();

    await exec.delete(agentInputs).where(eq(agentInputs.agentId, agent.id));
    for (const input of d.inputs) {
      let toolId: number | null = null;
      if (input.tool) {
        const tool = await exec.query.tools.findFirst({ where: eq(tools.key, input.tool), columns: { id: true } });
        if (!tool) throw new Error(`tool ${input.tool} disappeared during save`);
        toolId = tool.id;
      }
      await exec.insert(agentInputs).values({
        agentId: agent.id,
        name: input.name,
        description: input.description,
        source: input.source,
        schema: input.schema,
        required: input.required,
        trust: input.trust,
        exposeToModel: input.exposeToModel,
        maxChars: input.maxChars,
        overridable: input.overridable,
        defaultValue: input.defaultValue ?? null,
        systemKey: input.systemKey,
        toolId,
        argsMapping: input.argsMapping,
      });
    }
    await exec.delete(agentTools).where(eq(agentTools.agentId, agent.id));
    for (const t of d.tools) {
      const tool = await exec.query.tools.findFirst({ where: eq(tools.key, t.tool), columns: { id: true } });
      if (!tool) throw new Error(`tool ${t.tool} disappeared during save`);
      await exec.insert(agentTools).values({
        agentId: agent.id,
        toolId: tool.id,
        exposeAs: t.exposeAs,
        descriptionOverride: t.descriptionOverride,
        maxCalls: t.maxCalls,
        surface: t.surface ?? null,
      });
    }
    await exec.delete(agentCalls).where(eq(agentCalls.agentId, agent.id));
    for (const c of d.agents) {
      const child = await exec.query.agents.findFirst({ where: eq(agents.key, c.agent), columns: { id: true } });
      if (!child) throw new Error(`agent ${c.agent} disappeared during save`);
      await exec.insert(agentCalls).values({
        agentId: agent.id,
        childAgentId: child.id,
        exposeAs: c.exposeAs,
        descriptionOverride: c.descriptionOverride,
        maxCalls: c.maxCalls,
        surface: c.surface ?? null,
      });
    }
    await exec.insert(agentRevisions).values({ agentId: agent.id, revision, snapshot: d, createdBy });
    return agent;
  }
}

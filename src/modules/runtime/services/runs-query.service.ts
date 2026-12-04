import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { DRIZZLE } from '../../database/constants/database.constants.js';
import type { Database } from '../../database/types/database.types.js';
import { agentRunSteps, agentRuns } from '../../database/schema.js';
import { MAX_AGENT_CALL_DEPTH } from '../../agents/constants/agents.constants.js';

// Run history for the owning client: metadata and steps only (there is no content to return).
// A run that called agents comes back as a tree: each sub-run under `subRuns`, in call order.
@Injectable()
export class RunsQueryService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  async get(clientId: number, id: number) {
    const run = await this.load(clientId, eq(agentRuns.id, id));
    if (!run[0]) throw new NotFoundException({ code: 'RUN_NOT_FOUND', message: `No run ${id}` });
    return this.withSubRuns(clientId, run[0], 0);
  }

  private load(clientId: number, where: ReturnType<typeof eq>) {
    return this.db.query.agentRuns.findMany({
      where: and(where, eq(agentRuns.clientId, clientId)),
      orderBy: asc(agentRuns.id),
      with: { agent: { columns: { key: true } }, steps: { orderBy: asc(agentRunSteps.idx) } },
    });
  }

  private async withSubRuns(clientId: number, run: Awaited<ReturnType<RunsQueryService['load']>>[number], level: number): Promise<Record<string, unknown>> {
    const { agentId: _a, clientId: _c, agent, steps, ...rest } = run;
    // Depth is bounded at save time; the level guard only protects against inconsistent data.
    const children = level < MAX_AGENT_CALL_DEPTH ? await this.load(clientId, eq(agentRuns.parentRunId, run.id)) : [];
    return {
      ...rest,
      agent: agent.key,
      steps: steps.map(({ id: _i, runId: _r, ...s }) => s),
      subRuns: await Promise.all(children.map((c) => this.withSubRuns(clientId, c, level + 1))),
    };
  }
}

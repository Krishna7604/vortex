import { eq } from 'drizzle-orm';
import type { Database } from '../../database/types/database.types.js';
import { agentRunSteps, agentRuns } from '../../database/schema.js';
import type { RunResult, RunSink, RunStartMeta, StepRecord } from '../types/runtime.types.js';

/** Real runs: metadata rows only (agent_runs + agent_run_steps). Content is never written. */
export class DbRunSink implements RunSink {
  private runId: number | null = null;
  private idx = 0;

  constructor(private readonly db: Database) {}

  async start(meta: RunStartMeta): Promise<number> {
    const [row] = await this.db.insert(agentRuns).values({ ...meta, status: 'RUNNING' }).returning({ id: agentRuns.id });
    this.runId = row.id;
    return row.id;
  }

  async step(s: StepRecord): Promise<void> {
    if (this.runId === null) return;
    const idx = this.idx++; // assigned synchronously: parallel tool steps keep distinct indexes
    await this.db.insert(agentRunSteps).values({
      runId: this.runId,
      idx,
      kind: s.kind,
      name: s.name,
      origin: s.origin ?? null,
      ok: s.ok,
      code: s.code ?? null,
      ms: s.ms ?? null,
      bytes: s.bytes ?? null,
    });
  }

  async finish(r: Omit<RunResult, 'agent' | 'output' | 'runId'>): Promise<void> {
    if (this.runId === null) return;
    await this.db
      .update(agentRuns)
      .set({
        status: r.status,
        failReason: r.failReason ?? null,
        provider: r.usage.provider,
        model: r.usage.model,
        promptTokens: r.usage.promptTokens,
        completionTokens: r.usage.completionTokens,
        latencyMs: r.ms,
        finishedAt: new Date(),
      })
      .where(eq(agentRuns.id, this.runId));
  }

  child(): RunSink {
    return new DbRunSink(this.db); // its own run row; parent_run_id links the tree
  }

  trace(): void {
    /* never persist content */
  }
}

/** Dry-run: nothing is written; everything (including content) is returned to the admin. */
export class TraceRunSink implements RunSink {
  readonly steps: StepRecord[] = [];
  readonly data: Record<string, unknown> = {};

  async start(): Promise<null> {
    return null;
  }

  async step(s: StepRecord): Promise<void> {
    this.steps.push(s);
  }

  async finish(): Promise<void> {}

  /** Sub-run traces nest under `subRuns`, in call order. */
  child(agentKey: string): RunSink {
    const sub = new TraceRunSink();
    const list = (this.data.subRuns ??= []) as unknown[];
    list.push({ agent: agentKey, steps: sub.steps, data: sub.data });
    return sub;
  }

  trace(key: string, value: unknown): void {
    if (Array.isArray(this.data[key])) (this.data[key] as unknown[]).push(value);
    else if (key in this.data) this.data[key] = [this.data[key], value];
    else this.data[key] = value;
  }
}

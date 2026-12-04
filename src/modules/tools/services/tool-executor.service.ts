import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Injectable, Logger } from '@nestjs/common';
import { ToolsRepository } from '../tools.repository.js';
import { SchemaValidatorService } from './schema-validator.service.js';
import { AccessPolicy } from './access-policy.service.js';
import { HttpToolAdapter } from '../adapters/http-tool.adapter.js';
import { MAX_ATTEMPTS, RETRY_DELAY_MS } from '../constants/tools.constants.js';
import type { ToolAdapter } from '../types/tool-adapter.types.js';
import type { ToolCallContext, ToolCallFailure, ToolCallResult, VortexToolErrorCode } from '../types/tool-call.types.js';

// The ONLY way Vortex calls a tool, whatever the provider kind. Shared pipeline:
// access → args validation → adapter.invoke (with timeout + one retry on
// transient errors) → result validation. Never throws for tool problems.
// Never logs args or results.
@Injectable()
export class ToolExecutorService {
  private readonly logger = new Logger('ToolExecutor');
  private readonly adapters: Map<string, ToolAdapter>;

  constructor(
    private readonly repo: ToolsRepository,
    private readonly validator: SchemaValidatorService,
    private readonly access: AccessPolicy,
    http: HttpToolAdapter,
  ) {
    this.adapters = new Map<string, ToolAdapter>([[http.kind, http]]);
  }

  /** Kinds that can be registered (have an adapter). */
  supportedKinds(): string[] {
    return [...this.adapters.keys()];
  }

  async call(toolKey: string, args: unknown, ctx: ToolCallContext): Promise<ToolCallResult> {
    const started = Date.now();
    const result = await this.run(toolKey, args, ctx, started);
    this.logger.log(
      `${toolKey} client=${ctx.clientKey} subject=${ctx.subject}${ctx.runId ? ` run=${ctx.runId}` : ''} ` +
        `${result.ok ? `ok bytes=${result.bytes}` : `fail ${result.origin}:${result.code}`} ` +
        `ms=${result.ms} attempts=${result.attempts}`,
    );
    return result;
  }

  private async run(toolKey: string, args: unknown, ctx: ToolCallContext, started: number): Promise<ToolCallResult> {
    const fail = (code: VortexToolErrorCode, message: string, attempts = 0): ToolCallFailure => ({
      ok: false,
      code,
      origin: 'vortex',
      message,
      ms: Date.now() - started,
      attempts,
    });

    const tool = await this.repo.findTool(toolKey);
    if (!tool) return fail('TOOL_NOT_FOUND', `No tool "${toolKey}"`);
    if (!tool.enabled) return fail('TOOL_DISABLED', `Tool "${toolKey}" is disabled`);
    if (!tool.provider.enabled) return fail('PROVIDER_DISABLED', `Provider "${tool.provider.key}" is disabled`);
    if (!this.access.canUseTool(ctx.clientId, tool)) return fail('TOOL_FORBIDDEN', `Client "${ctx.clientKey}" may not use "${toolKey}"`);
    const adapter = this.adapters.get(tool.provider.kind);
    if (!adapter) return fail('KIND_UNSUPPORTED', `No adapter for provider kind "${tool.provider.kind}"`);

    const version = tool.updatedAt.toISOString();
    const argsCheck = this.validator.validate(`args:${tool.id}`, version, tool.argsSchema as object, args);
    if (!argsCheck.ok) return fail('ARGS_INVALID', argsCheck.errors.join('; '));

    const callId = randomUUID();
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const remaining = ctx.deadline === undefined ? Infinity : ctx.deadline - Date.now();
      if (remaining <= 0) return fail('TIMEOUT', 'Run deadline exceeded', attempt - 1);

      const outcome = await adapter.invoke({ tool, args, ctx, callId, timeoutMs: Math.min(tool.provider.timeoutMs, remaining) });

      if (outcome.kind === 'success') {
        const resultCheck = this.validator.validate(`result:${tool.id}`, version, tool.resultSchema as object, outcome.result);
        if (!resultCheck.ok) return fail('RESULT_INVALID', resultCheck.errors.join('; '), attempt);
        return { ok: true, result: outcome.result, ms: Date.now() - started, bytes: outcome.bytes, attempts: attempt };
      }
      if (outcome.kind === 'final') {
        return { ok: false, code: outcome.code, origin: outcome.origin, message: outcome.message, status: outcome.status, ms: Date.now() - started, attempts: attempt };
      }
      if (attempt === MAX_ATTEMPTS) return { ...fail(outcome.code, outcome.message, attempt), status: outcome.status };
      await sleep(RETRY_DELAY_MS);
    }
    return fail('NETWORK', 'No attempt made', MAX_ATTEMPTS); // unreachable
  }
}

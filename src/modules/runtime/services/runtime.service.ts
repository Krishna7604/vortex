import { BadRequestException, ForbiddenException, HttpException, Inject, Injectable, Logger, NotAcceptableException, NotFoundException } from '@nestjs/common';
import { DRIZZLE } from '../../database/constants/database.constants.js';
import type { Database } from '../../database/types/database.types.js';
import { AgentsRepository } from '../../agents/agents.repository.js';
import { applyMapping, inputDeps } from '../../agents/definition/args-mapping.js';
import { toolInputLayers } from '../../agents/definition/dependency-graph.js';
import { agentCallDescription, agentCallParameters } from '../../agents/definition/capability.js';
import { MAX_AGENT_CALL_DEPTH } from '../../agents/constants/agents.constants.js';
import { collectIds, parseIdPath, type IdPathStep } from '../../agents/definition/id-path.js';
import { SchemaValidatorService } from '../../tools/services/schema-validator.service.js';
import { ToolExecutorService } from '../../tools/services/tool-executor.service.js';
import { LlmGatewayService } from '../../gateway/services/llm-gateway.service.js';
import { LlmAbortedError, LlmStreamBrokenError, LlmUnavailableError } from '../../gateway/llm.errors.js';
import { ReasoningFilter } from './reasoning-filter.js';
import type { RunEmitter } from '../types/run-events.types.js';
import type { ChatMessage, LlmProviderName, ToolCall, ToolSpec } from '../../gateway/types/llm.types.js';
import { AccessPolicy } from '../../tools/services/access-policy.service.js';
import type { AgentDocument, AgentWithInputs } from '../../agents/types/agents.types.js';
import { capValue, scanForInjection } from './injection-guard.js';
import { assembleChatPrompt, assemblePrompt } from './prompt-assembler.js';
import { parseJsonOutput, stripReasoning } from './output-parser.js';
import { DbRunSink, TraceRunSink } from './run-sinks.js';
import { TokenBudget } from './token-budget.js';
import { AGENT_RESULT_MAX_CHARS, BLOCKED_TOOL_RESULT, CORRECTION } from '../constants/runtime.constants.js';
import type { Artifact, CallOutcome, ChatTurn, RunRequest, RunResult, RunSink, RunStatus } from '../types/runtime.types.js';

type Input = AgentWithInputs['inputs'][number];
interface Caller {
  id: number;
  key: string;
}
/** Something the model may call: a tool, or another agent (runs as a sub-run). */
interface Offered {
  kind: 'tool' | 'agent';
  key: string;
  maxCalls: number;
  maxResultChars: number;
  used: number;
  /** Artifact settings (idPath parsed once per run). */
  surface: { kind: string; idPath: IdPathStep[] | null } | null;
}
/** Set when this run is an agent call made by another run's model. */
interface ParentRun {
  runId: number | null;
  depth: number;
  deadline: number;
  budget: TokenBudget;
}
type CallResult = { ok: true; value: unknown } | { ok: false; code: string; message: string };

/** Everything a model-chosen call needs from the running run. */
interface CallContext {
  caller: Caller;
  subject: string;
  context: RunRequest['context'];
  runId: number | null;
  depth: number;
  deadline: number;
  budget: TokenBudget;
  usage: RunResult['usage'];
  signal?: AbortSignal;
  emitter?: RunEmitter;
}

// Executes one agent run (plans/agent-runtime-v1.md § 4–5):
//   validate request (400s, no run row) → start run → resolve TOOL inputs in
//   dependency order (parallel per layer) → guard untrusted inputs → assemble
//   prompt → model call(s) with output validation + retry → finish.
// Every failure after the run starts returns the agent's fallbackOutput with a
// status; callers branch on status. Content is never persisted.
@Injectable()
export class RuntimeService {
  private readonly logger = new Logger('Runtime');

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly agents: AgentsRepository,
    private readonly schemas: SchemaValidatorService,
    private readonly executor: ToolExecutorService,
    private readonly gateway: LlmGatewayService,
    private readonly access: AccessPolicy,
  ) {}

  /** `signal`: the caller went away (connection closed) → the run stops with status CANCELLED. */
  run(caller: Caller, req: RunRequest, signal?: AbortSignal): Promise<RunResult> {
    return this.execute(caller, req, new DbRunSink(this.db), { signal });
  }

  /**
   * Same run, delivered as events: run.started, text.delta…, run.completed. Only for agents with
   * delivery 'stream'. `signal` aborts everything (client disconnected) → status CANCELLED.
   * Errors before the run starts (400/403/404/406) are thrown, so they can still be plain JSON.
   */
  runStream(caller: Caller, req: RunRequest, emitter: RunEmitter, signal?: AbortSignal): Promise<RunResult> {
    return this.execute(caller, req, new DbRunSink(this.db), { emitter, signal });
  }

  /**
   * One CHAT turn (sessions): the same pipeline with the memory window before the new message,
   * every tool/agent call and result reported to `turn.recorder`. With an emitter: streamed.
   */
  runChat(caller: Caller, req: RunRequest, turn: ChatTurn, emitter?: RunEmitter, signal?: AbortSignal): Promise<RunResult> {
    return this.execute(caller, req, new DbRunSink(this.db), { emitter, signal, chat: turn });
  }

  /** Admin debugging: same pipeline, nothing persisted, full trace (including content) returned. */
  async dryRun(caller: Caller, req: RunRequest): Promise<RunResult & { trace: { steps: unknown[]; data: Record<string, unknown> } }> {
    const sink = new TraceRunSink();
    const result = await this.execute(caller, req, sink);
    return { ...result, trace: { steps: sink.steps, data: sink.data } };
  }

  private async execute(
    caller: Caller,
    req: RunRequest,
    sink: RunSink,
    opts: { emitter?: RunEmitter; signal?: AbortSignal; parent?: ParentRun; chat?: ChatTurn } = {},
  ): Promise<RunResult> {
    const started = Date.now();
    const { emitter, signal, parent, chat } = opts;
    const depth = parent ? parent.depth + 1 : 0;
    const agent = await this.agents.findWithInputs(req.agent);
    // Another client's agent looks exactly like a missing one.
    if (!agent || agent.ownerClientId !== caller.id) throw new NotFoundException({ code: 'AGENT_NOT_FOUND', message: `No agent "${req.agent}"` });
    if (!agent.enabled) throw new ForbiddenException({ code: 'AGENT_DISABLED', message: `Agent "${req.agent}" is disabled` });
    if (agent.kind === 'CHAT' && !chat) {
      throw new BadRequestException({ code: 'AGENT_KIND_MISMATCH', message: `"${req.agent}" is a CHAT agent: talk to it in a session (POST /v1/sessions/:id/messages)` });
    }
    if (chat && agent.kind !== 'CHAT') {
      throw new BadRequestException({ code: 'AGENT_KIND_MISMATCH', message: `"${req.agent}" is a TASK agent: run it with POST /v1/runs` });
    }
    if (emitter && agent.delivery !== 'stream') {
      throw new NotAcceptableException({ code: 'STREAM_NOT_SUPPORTED', message: `Agent "${req.agent}" is not configured for streaming (delivery: response)` });
    }

    const limits = agent.limits as AgentDocument['limits'];
    // A sub-run never outlives its parent, and its tokens count against every ancestor's budget.
    const deadline = parent ? Math.min(started + limits.timeoutMs, parent.deadline) : started + limits.timeoutMs;
    const budget = new TokenBudget(limits.maxTotalTokens, parent?.budget);
    const timezone = this.timezone(req.context.timezone);
    const system: Record<string, unknown> = { now: new Date(started).toISOString(), timezone };

    // Steps 1–2: caller-supplied, default and system values (400 on any problem; no run row).
    const values = this.resolveStatic(agent, req, system);

    const base = { agent: { key: agent.key, revision: agent.revision } };
    const usage: RunResult['usage'] = { promptTokens: 0, completionTokens: 0, provider: null, model: null };
    const runId = await sink.start({ agentId: agent.id, agentRevision: agent.revision, clientId: caller.id, subject: req.subject, parentRunId: parent?.runId ?? null, depth });
    emitter?.emit({ type: 'run.started', runId, agent: agent.key, revision: agent.revision });

    const artifacts: Artifact[] = [];
    const finish = async (status: RunStatus, output: unknown, failReason?: string): Promise<RunResult> => {
      const result: RunResult = {
        runId,
        status,
        output,
        ...(failReason ? { failReason } : {}),
        ...base,
        usage,
        ms: Date.now() - started,
        ...(artifacts.length ? { artifacts } : {}),
      };
      await sink.finish(result);
      emitter?.emit({ type: 'run.completed', runId, status, output, ...(failReason ? { failReason } : {}), usage, ms: result.ms });
      return result;
    };
    const cancelled = () => finish('CANCELLED', agent.fallbackOutput, 'cancelled');

    try {
      // Step 3: TOOL inputs, layer by layer.
      const unresolved = await this.resolveToolInputs(agent, values, system, { caller, subject: req.subject, runId, deadline, signal }, sink);
      if (signal?.aborted) return await cancelled();
      if (unresolved) return await finish('INPUT_UNRESOLVED', agent.fallbackOutput, unresolved);
      sink.trace('inputs', values);

      // Guard: untrusted values shown to the model are capped and scanned.
      const trusted: Record<string, unknown> = {};
      const data: Record<string, unknown> = {};
      for (const input of agent.inputs) {
        if (input.trust === 'TRUSTED') trusted[input.name] = values[input.name];
        if (!input.exposeToModel) continue;
        const capped = capValue(values[input.name] ?? null, input.maxChars);
        if (input.trust === 'UNTRUSTED' && values[input.name] != null) {
          const scan = scanForInjection(capped.text);
          await sink.step({ kind: 'GUARD', name: input.name, ok: !scan.suspicious, code: scan.suspicious ? scan.reasons.join(',') : undefined });
          if (scan.suspicious) return await finish('REFUSED', agent.fallbackOutput, `${input.name}: injection-suspected`);
        }
        data[input.name] = capped.value;
      }

      // On-demand tools and agent calls still usable right now (one may have been disabled since save).
      const offered = new Map<string, Offered>();
      const toolSpecs: ToolSpec[] = [];
      for (const t of agent.tools) {
        const usable = t.tool.enabled && t.tool.provider.enabled && this.access.canUseOwnedBy(caller.id, t.tool.provider.ownerClientId);
        if (!usable) {
          await sink.step({ kind: 'TOOL_CALL', name: t.tool.key, origin: 'MODEL', ok: false, code: 'TOOL_UNAVAILABLE' });
          continue;
        }
        offered.set(t.exposeAs, { kind: 'tool', key: t.tool.key, maxCalls: t.maxCalls, maxResultChars: t.tool.maxResultChars, used: 0, surface: surfaceOf(t.surface) });
        toolSpecs.push({ name: t.exposeAs, description: t.descriptionOverride ?? t.tool.description, parameters: t.tool.argsSchema as Record<string, unknown> });
      }
      for (const c of agent.calls) {
        // Depth is enforced at save time too; this guards definitions changed under a running tree.
        const usable = c.child.enabled && c.child.kind === 'TASK' && this.access.canUseOwnedBy(caller.id, c.child.ownerClientId) && depth < MAX_AGENT_CALL_DEPTH;
        if (!usable) {
          await sink.step({ kind: 'AGENT_CALL', name: c.child.key, origin: 'MODEL', ok: false, code: 'AGENT_UNAVAILABLE' });
          continue;
        }
        // The model sees the child's description (its capability contract) + Takes/Returns, like a tool.
        const callable = {
          description: c.child.description,
          inputs: c.child.inputs.map((i) => ({ name: i.name, source: i.source, schema: i.schema as Record<string, unknown>, required: i.required, description: i.description })),
          outputMode: c.child.outputMode,
          outputSchema: c.child.outputSchema as Record<string, unknown> | null,
        };
        offered.set(c.exposeAs, { kind: 'agent', key: c.child.key, maxCalls: c.maxCalls, maxResultChars: AGENT_RESULT_MAX_CHARS, used: 0, surface: surfaceOf(c.surface) });
        toolSpecs.push({ name: c.exposeAs, description: agentCallDescription(callable, c.descriptionOverride), parameters: agentCallParameters(callable) });
      }

      // Steps 4–5: prompt, then the model loop. Two separate budgets: `steps` (rounds that call
      // tools) and `retries` (invalid final answers, fed back with the validation error).
      const messages: ChatMessage[] = chat
        ? assembleChatPrompt({ instructions: agent.instructions, trusted, data, hasTools: toolSpecs.length > 0, history: chat.history, message: chat.message })
        : assemblePrompt({
            instructions: agent.instructions,
            trusted,
            data,
            outputMode: agent.outputMode,
            outputSchema: agent.outputSchema as object | null,
            hasTools: toolSpecs.length > 0,
          });
      sink.trace('messages', messages);
      const model = agent.model as AgentDocument['model'];
      let steps = 0;
      let retries = 0;

      // Streaming: visible text goes out as it's generated, with reasoning blocks filtered live.
      let filter = new ReasoningFilter();
      let streamedText = false;
      const onText = (t: string) => {
        const visible = filter.push(t);
        if (visible) {
          streamedText = true;
          emitter!.emit({ type: 'text.delta', text: visible });
        }
      };

      for (;;) {
        if (signal?.aborted) return await cancelled();
        let res;
        try {
          const llmReq = {
            messages,
            json: agent.outputMode === 'JSON',
            tools: toolSpecs.length ? toolSpecs : undefined,
            provider: model.provider as LlmProviderName | undefined,
            model: model.model,
            temperature: model.temperature,
            maxTokens: model.maxTokens,
            deadline,
            signal,
          };
          res = emitter ? await this.gateway.completeStream(llmReq, onText) : await this.gateway.complete(llmReq);
          if (emitter) {
            const rest = filter.flush();
            if (rest) {
              streamedText = true;
              emitter.emit({ type: 'text.delta', text: rest });
            }
          }
        } catch (e) {
          if (e instanceof LlmAbortedError || signal?.aborted) return await cancelled();
          if (e instanceof LlmStreamBrokenError) {
            await sink.step({ kind: 'LLM_CALL', name: e.provider, ok: false, code: 'STREAM_BROKEN' });
            return await finish('FAILED', agent.fallbackOutput, 'stream_broken');
          }
          if (!(e instanceof LlmUnavailableError)) throw e;
          await sink.step({ kind: 'LLM_CALL', name: e.attempts.map((a) => a.provider).join('|') || 'none', ok: false, code: 'LLM_UNAVAILABLE' });
          sink.trace('llmErrors', e.attempts);
          return await finish('FAILED', agent.fallbackOutput, Date.now() >= deadline ? 'timeout' : 'llm_unavailable');
        }
        usage.promptTokens += res.promptTokens;
        usage.completionTokens += res.completionTokens;
        usage.provider = res.provider;
        usage.model = res.model;
        budget.add(res.promptTokens + res.completionTokens);
        await sink.step({ kind: 'LLM_CALL', name: res.provider, ok: true, ms: res.ms, bytes: Buffer.byteLength(res.text) });
        sink.trace('answers', res.toolCalls.length ? { text: res.text, toolCalls: res.toolCalls } : res.text);

        if (budget.exceeded()) return await finish('FAILED', agent.fallbackOutput, 'token_budget');

        if (res.toolCalls.length > 0 && streamedText) {
          // Text written before calling tools/agents ("let me check…") isn't the answer: withdraw it.
          emitter!.emit({ type: 'text.reset' });
          streamedText = false;
          filter = new ReasoningFilter();
        }

        if (res.toolCalls.length > 0) {
          if (toolSpecs.length === 0) {
            // The model hallucinated tool use with none offered: treat as an invalid answer.
            await sink.step({ kind: 'VALIDATION', name: 'output', ok: false, code: 'UNEXPECTED_TOOL_CALL' });
            if (retries++ >= limits.maxRetries) return await finish('FAILED', agent.fallbackOutput, 'output_invalid');
            messages.push({ role: 'assistant', content: res.text }, { role: 'user', content: CORRECTION(['no tools are available; answer directly']) });
            continue;
          }
          if (steps++ >= limits.maxSteps) return await finish('FAILED', agent.fallbackOutput, 'max_steps');
          messages.push({ role: 'assistant', content: res.text, toolCalls: res.toolCalls });
          const ctx: CallContext = { caller, subject: req.subject, context: req.context, runId, depth, deadline, budget, usage, signal, emitter };
          // CHAT: the transcript gets every call first, then each result as it arrives.
          const kindOf = (name: string) => offered.get(name)?.kind ?? 'tool';
          await chat?.recorder.calls(res.toolCalls.map((call) => ({ call, kind: kindOf(call.name), target: offered.get(call.name)?.key ?? null })));
          const results = await Promise.all(
            res.toolCalls.map(async (call, i) => {
              const outcome = await this.runCall(call, i, offered, limits.maxToolCallsPerStep, ctx, sink);
              await chat?.recorder.result(call, kindOf(call.name), outcome);
              if (outcome.artifact) {
                // Surfaced: the client gets the validated result now; the model still gets it too.
                const artifact: Artifact = { callId: call.id, name: call.name, ...outcome.artifact };
                artifacts.push(artifact);
                emitter?.emit({ type: 'artifact', ...artifact });
                await chat?.recorder.artifact(call, outcome.artifact);
              }
              return outcome.message;
            }),
          );
          messages.push(...results);
          if (budget.exceeded()) return await finish('FAILED', agent.fallbackOutput, 'token_budget');
          continue;
        }

        const checked = this.checkOutput(agent, res.text);
        await sink.step({ kind: 'VALIDATION', name: 'output', ok: checked.ok, code: checked.ok ? undefined : 'OUTPUT_INVALID' });
        if (checked.ok) return await finish('SUCCEEDED', checked.value);
        if (retries++ >= limits.maxRetries) return await finish('FAILED', agent.fallbackOutput, 'output_invalid');
        messages.push({ role: 'assistant', content: res.text }, { role: 'user', content: CORRECTION(checked.errors) });
        if (streamedText) {
          // The caller already showed rejected text: tell it to discard before the retry streams.
          emitter!.emit({ type: 'text.reset' });
          streamedText = false;
        }
        filter = new ReasoningFilter();
      }
    } catch (e) {
      // Unexpected: never leave a run RUNNING, never return internals.
      this.logger.error(`run ${runId ?? '(dry)'} ${agent.key}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
      return finish('FAILED', agent.fallbackOutput, 'internal_error');
    }
  }

  private timezone(tz: string | undefined): string {
    if (tz === undefined) return 'UTC';
    try {
      new Intl.DateTimeFormat('en', { timeZone: tz });
      return tz;
    } catch {
      throw new BadRequestException({ code: 'INPUT_INVALID', message: [`context.timezone: "${tz}" is not an IANA time zone`] });
    }
  }

  /** Plan § 4 steps 1–2. Throws 400 listing every problem. */
  private resolveStatic(agent: AgentWithInputs, req: RunRequest, system: Record<string, unknown>): Record<string, unknown> {
    const byName = new Map(agent.inputs.map((i) => [i.name, i]));
    const problems: { code: string; message: string }[] = [];
    for (const name of Object.keys(req.inputs)) {
      const input = byName.get(name);
      if (!input) problems.push({ code: 'INPUT_UNKNOWN', message: `inputs.${name}: this agent has no such input` });
      else if (input.source !== 'USER' && !input.overridable) {
        problems.push({ code: 'INPUT_NOT_ALLOWED', message: `inputs.${name}: ${input.source} input can't be supplied by the caller` });
      }
    }

    const values: Record<string, unknown> = {};
    for (const input of agent.inputs) {
      const provided = Object.prototype.hasOwnProperty.call(req.inputs, input.name);
      if (provided && (input.source === 'USER' || input.overridable)) {
        const v = this.schemas.validate(`in:${agent.id}:${input.name}`, String(agent.revision), input.schema as object, req.inputs[input.name]);
        if (!v.ok) problems.push({ code: 'INPUT_INVALID', message: `inputs.${input.name}: ${v.errors.join('; ')}` });
        values[input.name] = req.inputs[input.name];
      } else if (input.source === 'USER') {
        if (input.required) problems.push({ code: 'INPUT_MISSING', message: `inputs.${input.name}: required` });
        values[input.name] = null;
      } else if (input.source === 'DEFAULT') {
        values[input.name] = input.defaultValue;
      } else if (input.source === 'SYSTEM') {
        values[input.name] = system[input.systemKey!];
      }
      // TOOL inputs are resolved after the run starts.
    }
    if (problems.length) {
      throw new BadRequestException({ code: problems[0].code, message: problems.map((p) => p.message) });
    }
    return values;
  }

  /** Plan § 4 step 3. Mutates `values`; returns a fail reason if a required input can't be resolved. */
  private async resolveToolInputs(
    agent: AgentWithInputs,
    values: Record<string, unknown>,
    system: Record<string, unknown>,
    ctx: { caller: Caller; subject: string; runId: number | null; deadline: number; signal?: AbortSignal },
    sink: RunSink,
  ): Promise<string | null> {
    const toolInputs = agent.inputs.filter((i) => i.source === 'TOOL' && !(i.overridable && i.name in values));
    const byName = new Map(toolInputs.map((i) => [i.name, i]));
    const order = toolInputLayers(new Map(toolInputs.map((i) => [i.name, inputDeps(i.argsMapping as Record<string, unknown>)])));
    if ('cycle' in order) return `inputs: dependency cycle (${order.cycle.join(', ')})`; // prevented at save time

    for (const layer of order.layers) {
      const failures = await Promise.all(layer.map((name) => this.resolveToolInput(agent, byName.get(name)!, values, system, ctx, sink)));
      const failed = failures.find((f) => f !== null);
      if (failed) return failed;
    }
    return null;
  }

  private async resolveToolInput(
    agent: AgentWithInputs,
    input: Input,
    values: Record<string, unknown>,
    system: Record<string, unknown>,
    ctx: { caller: Caller; subject: string; runId: number | null; deadline: number; signal?: AbortSignal },
    sink: RunSink,
  ): Promise<string | null> {
    const fail = (code: string): string | null => {
      values[input.name] = null;
      return input.required ? `${input.name}: ${code}` : null;
    };

    const { args, nullDeps } = applyMapping(input.argsMapping as Record<string, unknown>, values, system);
    if (nullDeps.length) {
      // "Call the tool only when its inputs exist."
      await sink.step({ kind: 'INPUT', name: input.name, ok: !input.required, code: 'DEPENDENCY_NULL' });
      return fail('DEPENDENCY_NULL');
    }
    const res = await this.executor.call(input.tool!.key, args, {
      clientId: ctx.caller.id,
      clientKey: ctx.caller.key,
      subject: ctx.subject,
      runId: ctx.runId ?? undefined,
      deadline: ctx.deadline,
      signal: ctx.signal,
    });
    await sink.step({
      kind: 'TOOL_CALL',
      name: input.tool!.key,
      origin: 'PREFETCH',
      ok: res.ok,
      code: res.ok ? undefined : res.code,
      ms: res.ms,
      bytes: res.ok ? res.bytes : undefined,
    });
    if (!res.ok) return fail(res.code);

    const v = this.schemas.validate(`in:${agent.id}:${input.name}`, String(agent.revision), input.schema as object, res.result);
    if (!v.ok) {
      await sink.step({ kind: 'VALIDATION', name: input.name, ok: false, code: 'SCHEMA_MISMATCH' });
      return fail('SCHEMA_MISMATCH');
    }
    values[input.name] = res.result;
    return null;
  }

  /**
   * Answers one model call (a tool or an agent). Problems go back to the model as an error result
   * (so it can correct itself) instead of failing the run. Every call gets a result: the LLM APIs
   * require an answer for each tool call id.
   */
  private async runCall(call: ToolCall, index: number, offered: Map<string, Offered>, maxPerStep: number, ctx: CallContext, sink: RunSink): Promise<CallOutcome> {
    let subRun: CallOutcome['subRun'];
    const reply = (content: unknown, status = 'ok'): CallOutcome => ({
      message: { role: 'tool', toolCallId: call.id, name: call.name, content: typeof content === 'string' ? content : JSON.stringify(content) },
      status,
      ...(subRun ? { subRun } : {}),
    });
    const error = (code: string, message: string) => reply({ error: { code, message } }, code);

    if (index >= maxPerStep) return error('TOO_MANY_CALLS', `At most ${maxPerStep} calls per step; call it again in your next step if still needed.`);
    const t = offered.get(call.name);
    if (!t) return error('UNKNOWN_TOOL', `No tool "${call.name}". Available: ${[...offered.keys()].join(', ')}.`);
    if (t.used >= t.maxCalls) return error('CALL_LIMIT', `"${call.name}" was already called ${t.maxCalls} times in this run.`);
    if (typeof call.arguments !== 'object' || call.arguments === null || Array.isArray(call.arguments)) {
      return error('ARGS_INVALID', 'Arguments must be a JSON object.');
    }
    t.used++;

    let result: CallResult;
    if (t.kind === 'tool') {
      ctx.emitter?.emit({ type: 'tool.started', callId: call.id, name: call.name });
      const res = await this.executor.call(t.key, call.arguments, {
        clientId: ctx.caller.id,
        clientKey: ctx.caller.key,
        subject: ctx.subject,
        runId: ctx.runId ?? undefined,
        deadline: ctx.deadline,
        signal: ctx.signal,
      });
      await sink.step({ kind: 'TOOL_CALL', name: t.key, origin: 'MODEL', ok: res.ok, code: res.ok ? undefined : res.code, ms: res.ms, bytes: res.ok ? res.bytes : undefined });
      ctx.emitter?.emit({ type: 'tool.finished', callId: call.id, name: call.name, ok: res.ok, ...(res.ok ? {} : { code: res.code }), ms: res.ms });
      result = res.ok ? { ok: true, value: res.result } : { ok: false, code: res.code, message: res.message };
    } else {
      ({ subRun, ...result } = await this.runAgentCall(call, t.key, ctx, sink));
    }
    if (!result.ok) return error(result.code, result.message);

    // Surfaced results go to the client whole and validated (tool resultSchema / agent outputSchema),
    // even when the guard below withholds them from the model: the client renders data, it doesn't
    // follow instructions.
    const value = result.value;
    const surfaced = (o: CallOutcome): CallOutcome =>
      t.surface ? { ...o, artifact: { kind: t.surface.kind, data: value, ...(t.surface.idPath ? { ids: collectIds(value, t.surface.idPath) } : {}) } } : o;

    // Results are untrusted (a called agent read untrusted data too): capped, then scanned;
    // suspicious content never reaches the model.
    const capped = capValue(value, t.maxResultChars);
    const scan = scanForInjection(capped.text);
    if (scan.suspicious) {
      await sink.step({ kind: 'GUARD', name: t.key, ok: false, code: scan.reasons.join(',') });
      return surfaced(reply(BLOCKED_TOOL_RESULT, 'BLOCKED'));
    }
    return surfaced(reply(capped.text));
  }

  /**
   * Runs a called agent as a sub-run: same runtime (inputs, guards, validation, its own tools and
   * agent calls), linked by parentRunId, inside the parent's deadline, token budget and cancellation.
   * Only a SUCCEEDED child's validated output goes back to the calling model.
   */
  private async runAgentCall(call: ToolCall, agentKey: string, ctx: CallContext, sink: RunSink): Promise<CallResult & { subRun?: CallOutcome['subRun'] }> {
    const started = Date.now();
    ctx.emitter?.emit({ type: 'agent.started', callId: call.id, name: call.name, agent: agentKey });
    let child: RunResult;
    try {
      child = await this.execute(
        ctx.caller,
        { agent: agentKey, subject: ctx.subject, inputs: call.arguments as Record<string, unknown>, context: ctx.context },
        sink.child(agentKey),
        { signal: ctx.signal, parent: { runId: ctx.runId, depth: ctx.depth, deadline: ctx.deadline, budget: ctx.budget } },
      );
    } catch (e) {
      // Refused before the child started (no sub-run): its inputs didn't validate, or it's gone/disabled.
      const code = e instanceof BadRequestException ? 'ARGS_INVALID' : 'AGENT_UNAVAILABLE';
      const message = e instanceof HttpException ? httpMessage(e) : 'The agent could not be started.';
      if (!(e instanceof HttpException)) this.logger.error(`agent call ${agentKey}: ${e instanceof Error ? e.message : String(e)}`);
      const ms = Date.now() - started;
      await sink.step({ kind: 'AGENT_CALL', name: agentKey, origin: 'MODEL', ok: false, code, ms });
      ctx.emitter?.emit({ type: 'agent.finished', callId: call.id, name: call.name, agent: agentKey, status: 'FAILED', runId: null, ms });
      return { ok: false, code, message };
    }
    ctx.usage.promptTokens += child.usage.promptTokens;
    ctx.usage.completionTokens += child.usage.completionTokens;
    const ok = child.status === 'SUCCEEDED';
    await sink.step({
      kind: 'AGENT_CALL',
      name: agentKey,
      origin: 'MODEL',
      ok,
      code: ok ? undefined : child.status,
      ms: child.ms,
      bytes: ok ? Buffer.byteLength(typeof child.output === 'string' ? child.output : JSON.stringify(child.output)) : undefined,
    });
    ctx.emitter?.emit({ type: 'agent.finished', callId: call.id, name: call.name, agent: agentKey, status: child.status, runId: child.runId, ms: child.ms });
    const subRun = { runId: child.runId, status: child.status, output: child.output, ...(child.failReason ? { failReason: child.failReason } : {}), usage: child.usage };
    if (ok) return { ok: true, value: child.output, subRun };
    return { ok: false, code: `AGENT_${child.status}`, message: `"${call.name}" did not finish (${child.failReason ?? child.status.toLowerCase()}).`, subRun };
  }

  private checkOutput(agent: AgentWithInputs, text: string): { ok: true; value: unknown } | { ok: false; errors: string[] } {
    const limits = agent.limits as AgentDocument['limits'];
    if (agent.outputMode === 'TEXT') {
      const t = stripReasoning(text);
      if (!t) return { ok: false, errors: ['the answer is empty'] };
      if (t.length > limits.maxOutputChars) return { ok: false, errors: [`the answer is longer than ${limits.maxOutputChars} characters`] };
      return { ok: true, value: t };
    }
    const parsed = parseJsonOutput(text);
    if (!parsed.ok) return { ok: false, errors: [parsed.error] };
    const v = this.schemas.validate(`out:${agent.id}`, String(agent.revision), agent.outputSchema as object, parsed.value);
    return v.ok ? { ok: true, value: parsed.value } : { ok: false, errors: v.errors };
  }
}

/** The message(s) of a Nest HTTP exception (our bodies are { code, message: string | string[] }). */
function httpMessage(e: HttpException): string {
  const body = e.getResponse() as { message?: unknown } | string;
  const m = typeof body === 'string' ? body : body.message;
  return Array.isArray(m) ? m.join('; ') : String(m ?? e.message);
}

/** A mapping's surface column → what runCall needs (a malformed idPath, prevented at save time, records no ids). */
function surfaceOf(s: { kind: string; idPath?: string } | null): Offered['surface'] {
  return s ? { kind: s.kind, idPath: s.idPath === undefined ? null : parseIdPath(s.idPath) } : null;
}

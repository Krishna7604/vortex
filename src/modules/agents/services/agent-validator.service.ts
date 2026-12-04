import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchemaValidatorService } from '../../tools/services/schema-validator.service.js';
import { AccessPolicy } from '../../tools/services/access-policy.service.js';
import { LlmGatewayService } from '../../gateway/services/llm-gateway.service.js';
import { placeholders } from '../definition/template.js';
import { hasNestedRef, inputDeps, isRefObject, parseRef } from '../definition/args-mapping.js';
import { toolInputLayers } from '../definition/dependency-graph.js';
import { checkCallGraph } from '../definition/call-graph.js';
import { checkIdPath, parseIdPath } from '../definition/id-path.js';
import {
  DEFAULT_AGENT_MAX_CALLS,
  DEFAULT_LIMITS,
  DEFAULT_MAX_CHARS,
  DEFAULT_MEMORY,
  DEFAULT_TOOL_MAX_CALLS,
  EXPOSE_AS_PATTERN,
  INPUT_NAME_PATTERN,
  MAX_AGENT_CALL_DEPTH,
  SURFACE_KIND_PATTERN,
  SYSTEM_KEYS,
} from '../constants/agents.constants.js';
import type { AgentBody } from '../dto/agent.dto.js';
import type { AgentDocument, DefinitionLookup, NormalizedAgentCall, NormalizedInput, NormalizedTool, Surface, ToolInfo } from '../types/agents.types.js';

const SYSTEM_SAMPLES: Record<string, unknown> = { now: '2026-01-01T00:00:00.000Z', timezone: 'UTC' };

// Save-time rules for agent definitions (plans/agent-runtime-v1.md § 7, checks 1–8).
// Collects EVERY problem; returns a normalized document (all defaults explicit).
@Injectable()
export class AgentValidatorService {
  constructor(
    private readonly schemas: SchemaValidatorService,
    private readonly access: AccessPolicy,
    private readonly gateway: LlmGatewayService,
    private readonly config: ConfigService,
  ) {}

  /** `selfKey`: the agent being saved (agent-call cycle/depth checks). */
  async validate(
    doc: AgentBody,
    ownerClientId: number,
    lookup: DefinitionLookup,
    at = '',
    selfKey = '',
  ): Promise<{ problems: string[]; document: AgentDocument }> {
    const problems: string[] = [];
    const p = (m: string) => problems.push(`${at}${m}`);

    // 1. Output contract + fallback
    if (doc.fallbackOutput === undefined) p('fallbackOutput: required (returned whenever a run fails)');
    if (doc.outputMode === 'JSON') {
      if (!doc.outputSchema) p('outputSchema: required when outputMode is JSON');
      else {
        const sp = this.schemas.checkSchema(doc.outputSchema);
        sp.forEach((m) => p(`outputSchema: ${m}`));
        if (sp.length === 0 && doc.fallbackOutput !== undefined) {
          const v = this.schemas.validateOnce(doc.outputSchema, doc.fallbackOutput);
          if (!v.ok) p(`fallbackOutput: must match outputSchema (${v.errors.join('; ')})`);
        }
      }
    } else {
      if (doc.outputSchema) p('outputSchema: not allowed when outputMode is TEXT');
      if (doc.fallbackOutput !== undefined && typeof doc.fallbackOutput !== 'string') p('fallbackOutput: must be a string when outputMode is TEXT');
    }

    // Streaming: TEXT only. (With tools/agent calls, text from a round that ends in calls is
    // withdrawn with text.reset; callers see tool/agent progress events instead.)
    if (doc.delivery === 'stream' && doc.outputMode !== 'TEXT') p('delivery: "stream" needs outputMode TEXT');

    // Kinds: CHAT agents answer in a session (TEXT, encrypted transcript); only TASK agents have no memory.
    if (doc.kind === 'CHAT') {
      if (doc.outputMode !== 'TEXT') p('outputMode: CHAT agents answer in text (outputMode TEXT)');
      if (!this.config.get<string>('SECRETS_ENCRYPTION_KEY')) p('kind: CHAT needs SECRETS_ENCRYPTION_KEY on this Vortex (session transcripts are stored encrypted)');
      if (selfKey) {
        const callers = await lookup.callers(selfKey);
        if (callers.length) p(`kind: CHAT agents can't be called by other agents, and ${callers.join(', ')} call${callers.length === 1 ? 's' : ''} this one`);
      }
    } else if (doc.memory) {
      p('memory: only CHAT agents have memory');
    }

    // 8. Model policy
    const provider = doc.model.provider;
    if (provider !== undefined) {
      if (!this.gateway.isKnown(provider)) p(`model.provider: unknown "${provider}"`);
      else if (!this.gateway.isAllowed(provider)) p(`model.provider: "${provider}" is not configured or not allowed in this environment`);
    } else {
      if (doc.model.model !== undefined) p('model.model: needs model.provider (model ids are provider-specific)');
      if (this.gateway.chain().length === 0) p('model: no LLM provider is configured and allowed');
    }
    // 6–8 for on-demand tools: exist, usable, enabled, unique names; some provider in the chain can call tools.
    const tools: NormalizedTool[] = [];
    const exposed = new Set<string>();
    const toolKeys = new Set<string>();
    for (const [i, t] of doc.tools.entries()) {
      const tp = (m: string) => p(`tools[${i}].${m}`);
      if (!EXPOSE_AS_PATTERN.test(t.exposeAs)) tp('exposeAs: lowercase letters/digits/_ starting with a letter (max 64)');
      if (exposed.has(t.exposeAs)) tp(`exposeAs: "${t.exposeAs}" is used twice`);
      exposed.add(t.exposeAs);
      if (toolKeys.has(t.tool)) tp(`tool: "${t.tool}" is mapped twice`);
      toolKeys.add(t.tool);
      const tool = await lookup.tool(t.tool);
      if (!tool) tp(`tool: no tool "${t.tool}"`);
      else if (!this.access.canUseOwnedBy(ownerClientId, tool.ownerClientId)) tp(`tool: "${t.tool}" can't be used by this agent's client`);
      else if (!tool.enabled || !tool.providerEnabled) tp(`tool: "${t.tool}" is disabled`);
      // Artifacts: the tool's result schema (checked on every call) is the artifact's contract.
      if (t.surface) this.checkSurface(t.surface, tool?.resultSchema ?? null, 'the tool\'s resultSchema', (m) => tp(`surface.${m}`));
      tools.push({
        tool: t.tool,
        exposeAs: t.exposeAs,
        descriptionOverride: t.descriptionOverride ?? null,
        maxCalls: t.maxCalls ?? DEFAULT_TOOL_MAX_CALLS,
        ...(t.surface ? { surface: normalizeSurface(t.surface) } : {}),
      });
    }
    // Agent calls: the child exists, is usable and enabled; names unique across tools AND agents;
    // no cycles; call chains at most MAX_AGENT_CALL_DEPTH deep (counting agents that call this one).
    const calls: NormalizedAgentCall[] = [];
    const childKeys = new Set<string>();
    for (const [i, c] of doc.agents.entries()) {
      const cp = (m: string) => p(`agents[${i}].${m}`);
      if (!EXPOSE_AS_PATTERN.test(c.exposeAs)) cp('exposeAs: lowercase letters/digits/_ starting with a letter (max 64)');
      if (exposed.has(c.exposeAs)) cp(`exposeAs: "${c.exposeAs}" is already used by a tool or agent`);
      exposed.add(c.exposeAs);
      if (childKeys.has(c.agent)) cp(`agent: "${c.agent}" is mapped twice`);
      childKeys.add(c.agent);
      if (c.agent === selfKey) cp("agent: an agent can't call itself");
      else {
        const child = await lookup.agent(c.agent);
        if (!child) cp(`agent: no agent "${c.agent}"`);
        else if (!this.access.canUseOwnedBy(ownerClientId, child.ownerClientId)) cp(`agent: "${c.agent}" can't be used by this agent's client`);
        else if (!child.enabled) cp(`agent: "${c.agent}" is disabled`);
        else if (child.kind !== 'TASK') cp(`agent: "${c.agent}" is a CHAT agent; only TASK agents can be called`);
        // Artifacts: only a JSON agent's output has a contract (its outputSchema) a client can render.
        if (c.surface && child) {
          if (child.outputMode !== 'JSON') cp(`surface: "${c.agent}" answers in text; only JSON agents (validated against an outputSchema) can be surfaced`);
          else this.checkSurface(c.surface, child.outputSchema, 'the agent\'s outputSchema', (m) => cp(`surface.${m}`));
        } else if (c.surface) this.checkSurface(c.surface, null, '', (m) => cp(`surface.${m}`));
      }
      calls.push({
        agent: c.agent,
        exposeAs: c.exposeAs,
        descriptionOverride: c.descriptionOverride ?? null,
        maxCalls: c.maxCalls ?? DEFAULT_AGENT_MAX_CALLS,
        ...(c.surface ? { surface: normalizeSurface(c.surface) } : {}),
      });
    }
    if (selfKey && problems.length === 0) {
      // Also when this agent calls nothing: agents above it may now be too deep through it.
      const graph = { calls: async (k: string) => (await lookup.agent(k))?.calls ?? [], callers: (k: string) => lookup.callers(k) };
      (await checkCallGraph(selfKey, [...childKeys], graph, MAX_AGENT_CALL_DEPTH)).forEach(p);
    }

    if (doc.tools.length > 0 || doc.agents.length > 0) {
      const pinned = provider && this.gateway.isKnown(provider) ? provider : undefined;
      if ((provider === undefined || pinned) && this.gateway.chain(pinned, true).length === 0) {
        p(pinned ? `model.provider: "${pinned}" can't call tools` : 'model: no configured LLM provider supports tool calling (needed for tools and agent calls)');
      }
    }

    // 2. Inputs
    const names = new Set<string>();
    const inputs: NormalizedInput[] = [];
    for (const [i, input] of doc.inputs.entries()) {
      const ip = (m: string) => p(`inputs[${i}].${m}`);
      if (!INPUT_NAME_PATTERN.test(input.name)) ip('name: letters/digits/_ starting with a lowercase letter');
      if (names.has(input.name)) ip(`name: "${input.name}" is used twice`);
      names.add(input.name);

      const schemaOk = this.schemas.checkSchema(input.schema);
      schemaOk.forEach((m) => ip(`schema: ${m}`));
      // Tool results are never trusted, whatever the definition claims (the claim itself is reported below).
      const trust =
        input.source === 'TOOL' ? 'UNTRUSTED' : (input.trust ?? (input.source === 'DEFAULT' || input.source === 'SYSTEM' ? 'TRUSTED' : 'UNTRUSTED'));
      const forbid = (field: keyof typeof input, why: string) => {
        if (input[field] !== undefined && !(field === 'overridable' && input.overridable === false)) ip(`${String(field)}: ${why}`);
      };

      if (input.source === 'USER') {
        forbid('defaultValue', 'only for DEFAULT inputs');
        forbid('systemKey', 'only for SYSTEM inputs');
        forbid('tool', 'only for TOOL inputs');
        forbid('argsMapping', 'only for TOOL inputs');
        if (input.overridable) ip('overridable: USER inputs always come from the caller');
      } else if (input.source === 'DEFAULT') {
        if (input.defaultValue === undefined || input.defaultValue === null) ip('defaultValue: required (use required:false for "no value")');
        else if (schemaOk.length === 0) {
          const v = this.schemas.validateOnce(input.schema, input.defaultValue);
          if (!v.ok) ip(`defaultValue: must match schema (${v.errors.join('; ')})`);
        }
        forbid('systemKey', 'only for SYSTEM inputs');
        forbid('tool', 'only for TOOL inputs');
        forbid('argsMapping', 'only for TOOL inputs');
      } else if (input.source === 'SYSTEM') {
        if (!input.systemKey || !(SYSTEM_KEYS as readonly string[]).includes(input.systemKey)) ip(`systemKey: one of ${SYSTEM_KEYS.join(', ')}`);
        else if (schemaOk.length === 0 && !this.schemas.validateOnce(input.schema, SYSTEM_SAMPLES[input.systemKey]).ok) {
          ip(`schema: must accept a ${input.systemKey} value (a string)`);
        }
        forbid('defaultValue', 'only for DEFAULT inputs');
        forbid('tool', 'only for TOOL inputs');
        forbid('argsMapping', 'only for TOOL inputs');
        if (input.overridable) ip('overridable: SYSTEM values come from the platform');
      } else {
        // TOOL
        if (input.trust === 'TRUSTED') ip('trust: tool results are always UNTRUSTED');
        forbid('defaultValue', 'only for DEFAULT inputs');
        forbid('systemKey', 'only for SYSTEM inputs');
        if (!input.argsMapping) ip('argsMapping: required for TOOL inputs');
        if (!input.tool) ip('tool: required for TOOL inputs');
        else {
          const tool = await lookup.tool(input.tool);
          if (!tool) ip(`tool: no tool "${input.tool}"`);
          else {
            // 6. Ownership/access + enabled
            if (!this.access.canUseOwnedBy(ownerClientId, tool.ownerClientId)) ip(`tool: "${input.tool}" can't be used by this agent's client`);
            else if (!tool.enabled || !tool.providerEnabled) ip(`tool: "${input.tool}" is disabled`);
            if (input.argsMapping) this.checkMapping(input.argsMapping, tool, (m) => ip(`argsMapping.${m}`));
          }
        }
      }

      inputs.push({
        name: input.name,
        description: input.description ?? null,
        source: input.source,
        schema: input.schema,
        required: input.required,
        trust,
        exposeToModel: input.exposeToModel,
        maxChars: input.maxChars ?? DEFAULT_MAX_CHARS,
        overridable: input.overridable,
        defaultValue: input.source === 'DEFAULT' ? input.defaultValue : null,
        systemKey: input.source === 'SYSTEM' ? (input.systemKey as NormalizedInput['systemKey']) : null,
        tool: input.source === 'TOOL' ? (input.tool ?? null) : null,
        argsMapping: input.source === 'TOOL' ? (input.argsMapping ?? null) : null,
      });
    }

    // 3. References exist; no dependency cycles
    const deps = new Map<string, string[]>();
    for (const [i, input] of inputs.entries()) {
      if (input.source !== 'TOOL' || !input.argsMapping) continue;
      const refs = inputDeps(input.argsMapping);
      for (const r of refs) {
        if (r === input.name) p(`inputs[${i}].argsMapping: "${input.name}" can't reference itself`);
        else if (!names.has(r)) p(`inputs[${i}].argsMapping: references unknown input "${r}"`);
      }
      deps.set(input.name, refs.filter((r) => r !== input.name));
    }
    const order = toolInputLayers(deps);
    if ('cycle' in order) p(`inputs: dependency cycle between TOOL inputs: ${order.cycle.join(' → ')}`);

    // 5. Instructions reference only existing TRUSTED inputs
    const byName = new Map(inputs.map((x) => [x.name, x]));
    for (const expr of placeholders(doc.instructions)) {
      const name = expr.startsWith('input.') ? expr.slice('input.'.length) : null;
      const input = name ? byName.get(name) : undefined;
      if (!name) p(`instructions: "{{${expr}}}" is not allowed; only {{input.<name>}}`);
      else if (!input) p(`instructions: {{input.${name}}} references an unknown input`);
      else if (input.trust !== 'TRUSTED') p(`instructions: {{input.${name}}} is UNTRUSTED; untrusted data goes in the data block, not the instructions`);
    }

    return {
      problems,
      document: {
        description: doc.description,
        instructions: doc.instructions,
        kind: doc.kind,
        memory:
          doc.kind === 'CHAT'
            ? {
                maxTurns: doc.memory?.maxTurns ?? DEFAULT_MEMORY.maxTurns,
                maxTokens: doc.memory?.maxTokens ?? DEFAULT_MEMORY.maxTokens,
                retentionDays: doc.memory?.retentionDays ?? DEFAULT_MEMORY.retentionDays,
              }
            : null,
        outputMode: doc.outputMode,
        delivery: doc.delivery,
        outputSchema: doc.outputMode === 'JSON' ? (doc.outputSchema ?? null) : null,
        fallbackOutput: doc.fallbackOutput,
        model: doc.model,
        limits: {
          maxRetries: doc.limits.maxRetries ?? DEFAULT_LIMITS.maxRetries,
          timeoutMs: doc.limits.timeoutMs ?? DEFAULT_LIMITS.timeoutMs,
          maxOutputChars: doc.limits.maxOutputChars ?? DEFAULT_LIMITS.maxOutputChars,
          maxSteps: doc.limits.maxSteps ?? DEFAULT_LIMITS.maxSteps,
          maxToolCallsPerStep: doc.limits.maxToolCallsPerStep ?? DEFAULT_LIMITS.maxToolCallsPerStep,
          maxTotalTokens: doc.limits.maxTotalTokens ?? DEFAULT_LIMITS.maxTotalTokens,
        },
        enabled: doc.enabled,
        inputs,
        tools,
        agents: calls,
      },
    };
  }

  /** `schema`: the result's schema (null when the target is missing; that is reported elsewhere). */
  private checkSurface(surface: Surface, schema: Record<string, unknown> | null, schemaName: string, problem: (m: string) => void): void {
    if (!SURFACE_KIND_PATTERN.test(surface.kind)) problem(`kind: "<app>.<thing>", lowercase (e.g. "mailmole.messages")`);
    if (surface.idPath === undefined) return;
    const steps = parseIdPath(surface.idPath);
    if (!steps) problem('idPath: "$" followed by .field and [*] steps, e.g. "$.messages[*].threadId"');
    else if (schema) {
      const why = checkIdPath(steps, schema);
      if (why) problem(`idPath: ${why} (${schemaName})`);
    }
  }

  // 4. Required args present; literals valid; references well-formed.
  private checkMapping(mapping: Record<string, unknown>, tool: ToolInfo, problem: (m: string) => void): void {
    const props = (tool.argsSchema.properties ?? {}) as Record<string, object>;
    const required = Array.isArray(tool.argsSchema.required) ? (tool.argsSchema.required as string[]) : [];
    for (const r of required) if (!(r in mapping)) problem(`${r}: required by ${tool.key}`);
    for (const [arg, value] of Object.entries(mapping)) {
      if (tool.argsSchema.additionalProperties === false && !(arg in props)) {
        problem(`${arg}: ${tool.key} doesn't accept this argument`);
        continue;
      }
      if (isRefObject(value)) {
        const ref = parseRef(value.$from);
        if (!ref) problem(`${arg}: "$from" must be "input.<name>" or "system.<key>"`);
        else if (ref.scope === 'system' && !(SYSTEM_KEYS as readonly string[]).includes(ref.name)) problem(`${arg}: unknown system key "${ref.name}"`);
        continue;
      }
      if (hasNestedRef(value)) {
        problem(`${arg}: "$from" references are only allowed as whole argument values`);
        continue;
      }
      if (props[arg]) {
        const v = this.schemas.validateOnce(props[arg], value);
        if (!v.ok) problem(`${arg}: ${v.errors.join('; ')}`);
      }
    }
  }
}

const normalizeSurface = (s: Surface): Surface => (s.idPath === undefined ? { kind: s.kind } : { kind: s.kind, idPath: s.idPath });

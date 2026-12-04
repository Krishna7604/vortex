import { z } from 'zod';
import { agentBody } from '../dto/agent.dto.js';
import {
  AGENT_KEY_PATTERN,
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

/** Bump when the document shape changes in a way an editor must know about. */
export const DEFINITION_SCHEMA_VERSION = 1;

/**
 * Rules the JSON Schema can't express (they span fields or need the registry). The validator
 * (AgentValidatorService) is the source of truth; `POST …/agents/:key/validate` runs it without saving.
 */
export const DEFINITION_RULES: { path: string; rule: string }[] = [
  { path: 'outputSchema', rule: 'Required when outputMode is JSON; not allowed when TEXT. Must be a valid JSON Schema.' },
  { path: 'fallbackOutput', rule: 'Required. Must match outputSchema (JSON) or be a string (TEXT).' },
  { path: 'delivery', rule: '"stream" needs outputMode TEXT.' },
  { path: 'kind', rule: "CHAT agents answer in TEXT, need the platform's encryption key, and can't be called by other agents." },
  { path: 'memory', rule: 'Only CHAT agents have memory.' },
  { path: 'model', rule: 'provider must be configured and allowed here; model needs provider. With tools or agent calls, some usable provider must support tool calling.' },
  { path: 'tools[].tool', rule: "Must exist, be enabled, and belong to the agent's client (owner only today)." },
  { path: 'tools[].exposeAs, agents[].exposeAs', rule: 'Unique across tools and agent calls; each tool/agent mapped once.' },
  { path: 'agents[].agent', rule: `An enabled TASK agent of the same client, not itself. No call cycles; call chains at most ${MAX_AGENT_CALL_DEPTH} deep, counting agents that call this one.` },
  { path: '…surface', rule: "kind is \"<app>.<thing>\". idPath must reach an id in the tool's resultSchema / the agent's outputSchema. Only JSON agents can be surfaced." },
  { path: 'inputs[].name', rule: 'Unique.' },
  { path: 'inputs[] by source', rule: 'USER: no defaultValue/systemKey/tool/argsMapping, not overridable. DEFAULT: defaultValue matching schema. SYSTEM: systemKey, not overridable. TOOL: tool + argsMapping, always UNTRUSTED.' },
  { path: 'inputs[].argsMapping', rule: 'Covers the tool\'s required args; literals match the args schema; "$from" refs only as whole values, to existing inputs (not itself) or system keys; no cycles between TOOL inputs.' },
  { path: 'instructions', rule: 'Only {{input.<name>}} placeholders, and only for TRUSTED inputs (untrusted data goes in the data block).' },
];

let cached: Record<string, unknown> | undefined;

/** JSON Schema (2020-12) of the document apps send: generated from the same zod schema that checks requests. */
export function agentDefinitionJsonSchema(): Record<string, unknown> {
  cached ??= {
    $id: `vortex:agent-definition/v${DEFINITION_SCHEMA_VERSION}`,
    title: 'Vortex agent definition',
    ...z.toJSONSchema(agentBody, { io: 'input', unrepresentable: 'any' }),
  };
  return cached;
}

/** Everything an editor needs besides the schema: key format, defaults applied at save, vocabulary. */
export const definitionFacts = () => ({
  key: { pattern: AGENT_KEY_PATTERN.source, example: 'mailmole.thread-labeler' },
  patterns: { inputName: INPUT_NAME_PATTERN.source, exposeAs: EXPOSE_AS_PATTERN.source, surfaceKind: SURFACE_KIND_PATTERN.source },
  defaults: {
    limits: DEFAULT_LIMITS,
    memory: DEFAULT_MEMORY,
    toolMaxCalls: DEFAULT_TOOL_MAX_CALLS,
    agentMaxCalls: DEFAULT_AGENT_MAX_CALLS,
    inputMaxChars: DEFAULT_MAX_CHARS,
  },
  maxAgentCallDepth: MAX_AGENT_CALL_DEPTH,
  systemKeys: [...SYSTEM_KEYS],
});

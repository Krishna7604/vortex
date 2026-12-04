import { z } from 'zod';
import { AGENT_KEY_PATTERN, EXPOSE_AS_PATTERN, INPUT_NAME_PATTERN, SURFACE_KIND_PATTERN } from '../constants/agents.constants.js';

// The agent definition document. These zod schemas check request bodies AND generate the
// published JSON Schema (GET /v1/schema/agent-definition), so the `.meta()` text here is what an
// editor shows next to each field. `pattern` in meta is a hint for editors only: the validator
// (AgentValidatorService) enforces it, so that every problem is reported together.

const jsonObject = z.record(z.string(), z.unknown());
const hint = (re: RegExp) => re.source;

export const agentKeyParam = z.string().regex(AGENT_KEY_PATTERN, 'agent key must be "<client>.<name>", e.g. "mailmole.thread-labeler"');

export const agentInputBody = z
  .object({
    name: z.string().meta({ description: 'Input name, used as {{input.<name>}} and in "$from" refs.', pattern: hint(INPUT_NAME_PATTERN) }),
    description: z.string().max(500).optional().meta({ description: 'What the value is (shown to the model and to callers).' }),
    source: z.enum(['USER', 'DEFAULT', 'SYSTEM', 'TOOL']).meta({
      description: 'Where the value comes from: USER (the caller), DEFAULT (defaultValue), SYSTEM (systemKey: now/timezone), TOOL (a tool called before the model, with argsMapping).',
    }),
    schema: jsonObject.meta({ description: 'JSON Schema the value must match.' }),
    required: z.boolean().default(true),
    trust: z.enum(['TRUSTED', 'UNTRUSTED']).optional().meta({
      description: 'TRUSTED values may appear in instructions; UNTRUSTED ones only in the data block. Default: TRUSTED for DEFAULT/SYSTEM, UNTRUSTED otherwise; TOOL is always UNTRUSTED.',
    }),
    exposeToModel: z.boolean().default(true).meta({ description: 'false: resolved but not shown to the model (e.g. only used by other inputs).' }),
    maxChars: z.number().int().min(1).max(100_000).optional().meta({ description: 'Longest serialized value; longer values are cut. Default 12000.' }),
    overridable: z.boolean().default(false).meta({ description: 'DEFAULT/TOOL only: the caller may send the value instead.' }),
    defaultValue: z.unknown().optional().meta({ description: 'DEFAULT only: the value (must match schema).' }),
    systemKey: z.string().optional().meta({ description: 'SYSTEM only: "now" or "timezone".' }),
    tool: z.string().optional().meta({ description: 'TOOL only: tool key, e.g. "mailmole.threads.get".' }),
    argsMapping: jsonObject.optional().meta({
      description: 'TOOL only: tool arguments. Each value is a literal or {"$from": "input.<name>" | "system.<key>"}.',
    }),
  })
  .strict();

export const surfaceBody = z
  .object({
    kind: z.string().meta({ description: 'Artifact kind the client renders, "<app>.<thing>", e.g. "mailmole.messages".', pattern: hint(SURFACE_KIND_PATTERN) }),
    idPath: z.string().optional().meta({
      description: 'Picks the ids the transcript keeps, e.g. "$.messages[*].threadId" ($, .field, [*]). Checked against the result schema.',
    }),
  })
  .strict()
  .meta({
    description:
      'Artifact: a successful result is also sent straight to the client (artifact stream event, artifacts[] in JSON results) to render, e.g. as cards.',
  });

export const agentToolBody = z
  .object({
    tool: z.string().meta({ description: 'Tool key, e.g. "mailmole.messages.search".' }),
    exposeAs: z.string().meta({ description: 'Name the model sees (unique across tools and agents).', pattern: hint(EXPOSE_AS_PATTERN) }),
    descriptionOverride: z.string().trim().min(10).max(1000).optional().meta({ description: "Replaces the tool's description for this agent's model." }),
    maxCalls: z.number().int().min(1).max(20).optional().meta({ description: 'Calls allowed per run. Default 3.' }),
    surface: surfaceBody.optional(),
  })
  .strict()
  .meta({ description: 'On-demand tool: the model decides whether to call it.' });

export const agentCallBody = z
  .object({
    agent: z.string().meta({ description: 'Key of a TASK agent of the same client.' }),
    exposeAs: z.string().meta({ description: 'Name the model sees (unique across tools and agents).', pattern: hint(EXPOSE_AS_PATTERN) }),
    descriptionOverride: z.string().trim().min(10).max(1000).optional().meta({ description: "Replaces the agent's description for this agent's model." }),
    maxCalls: z.number().int().min(1).max(10).optional().meta({ description: 'Calls allowed per run. Default 3.' }),
    surface: surfaceBody.optional().meta({ description: 'Only for JSON agents: their validated output is the artifact.' }),
  })
  .strict()
  .meta({ description: 'Another agent the model may call like a tool (it runs as a sub-run; its output is the result).' });

/** An agent definition document (what apps send; also stored as revision snapshots after normalization). */
export const agentBody = z
  .object({
    description: z
      .string()
      .trim()
      .min(20, 'describe what the agent does (at least 20 characters): calling agents read it')
      .max(1000)
      .meta({ description: 'What this agent can do. Calling agents read it to decide when to call it, like a tool description.' }),
    instructions: z
      .string()
      .trim()
      .min(1)
      .max(20_000)
      .meta({ description: 'System instructions. May use {{input.<name>}} for TRUSTED inputs only.' }),
    kind: z
      .enum(['TASK', 'CHAT'])
      .default('TASK')
      .meta({ description: 'TASK: inputs → one output (POST /v1/runs). CHAT: a session-based conversation (POST /v1/sessions/:id/messages).' }),
    memory: z
      .object({
        maxTurns: z.number().int().min(1).max(50).optional().meta({ description: 'Earlier turns the model sees. Default 20.' }),
        maxTokens: z.number().int().min(1_000).max(100_000).optional().meta({ description: 'Token cap on those turns. Default 12000.' }),
        retentionDays: z.number().int().min(1).max(365).optional().meta({ description: 'Days transcripts are kept. Default 30.' }),
      })
      .strict()
      .optional()
      .meta({ description: 'CHAT only: earlier turns the model sees (newest first, until either cap) and transcript retention.' }),
    outputMode: z.enum(['JSON', 'TEXT']).meta({ description: 'JSON: validated against outputSchema. TEXT: free text.' }),
    delivery: z
      .enum(['response', 'stream'])
      .default('response')
      .meta({ description: '"stream": callers may receive the answer as SSE events (TEXT agents only).' }),
    outputSchema: jsonObject.optional().meta({ description: 'JSON Schema of the output; required when outputMode is JSON.' }),
    fallbackOutput: z.unknown().meta({ description: 'Returned whenever a run fails. Must match outputSchema (JSON) or be a string (TEXT).' }),
    model: z
      .object({
        provider: z.string().optional().meta({ description: 'Pin a provider (see providers in the schema response). Default: the platform chain.' }),
        model: z.string().min(1).max(200).optional().meta({ description: 'Provider-specific model id; needs provider.' }),
        temperature: z.number().min(0).max(2).optional(),
        maxTokens: z.number().int().min(1).max(8_000).optional(),
      })
      .strict()
      .default({}),
    limits: z
      .object({
        maxRetries: z.number().int().min(0).max(3).optional().meta({ description: 'Retries when the answer is invalid. Default 1.' }),
        timeoutMs: z.number().int().min(1_000).max(120_000).optional().meta({ description: 'Whole-run time limit. Default 30000.' }),
        maxOutputChars: z.number().int().min(1).max(100_000).optional().meta({ description: 'Default 8000.' }),
        maxSteps: z.number().int().min(1).max(10).optional().meta({ description: 'Model rounds (tool/agent calls in between). Default 4.' }),
        maxToolCallsPerStep: z.number().int().min(1).max(5).optional().meta({ description: 'Default 3.' }),
        maxTotalTokens: z.number().int().min(1_000).max(500_000).optional().meta({ description: 'Token budget for this run and all its sub-runs. Default: none.' }),
      })
      .strict()
      .default({}),
    enabled: z.boolean().default(true),
    inputs: z.array(agentInputBody).max(50).default([]),
    tools: z.array(agentToolBody).max(20).default([]),
    agents: z.array(agentCallBody).max(10).default([]),
  })
  .strict();

export type AgentBody = z.output<typeof agentBody>;
export type AgentInputBody = z.output<typeof agentInputBody>;

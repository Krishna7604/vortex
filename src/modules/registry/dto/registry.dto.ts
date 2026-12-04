import { z } from 'zod';
import { PROVIDER_KEY_PATTERN, TOOL_KEY_PATTERN, TOOL_NAME_PATTERN } from '../../tools/constants/tools.constants.js';
import { agentBody } from '../../agents/dto/agent.dto.js';

const jsonObject = z.record(z.string(), z.unknown());

export const providerKeyParam = z.string().regex(PROVIDER_KEY_PATTERN, 'provider key must be "<client>" or "<client>-<name>"');
export const toolKeyParam = z.string().regex(TOOL_KEY_PATTERN, 'tool key must be "<provider>.<name>", e.g. "mailmole.threads.get"');
/** Optional graph focus (`?agent=` / `?tool=`): a key, at most 200 chars; unknown keys are 404s. */
export const graphFocusParam = z.string().min(1).max(200).optional();
/** Admin graph: `?client=` limits it to one client's namespace. */
export const graphClientParam = z.string().min(1).max(64).optional();
export const secretNameParam = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/, 'secret name: lowercase letters/digits/"-"');

const providerFields = {
  kind: z.enum(['http', 'builtin', 'mcp', 'rest', 'agent']).default('http'),
  baseUrl: z.string(),
  secretRef: z.string(),
  timeoutMs: z.number().int().min(100).max(30_000).default(5_000),
  enabled: z.boolean().default(true),
};

/** Client route: the owner is always the caller. */
export const providerBody = z.object(providerFields).strict();
/** Admin route: names the owner client. */
export const adminProviderBody = z.object({ owner: z.string(), ...providerFields }).strict();
export type ProviderBody = z.output<typeof providerBody>;

const toolFields = {
  path: z.string(),
  description: z.string().trim().min(10).max(1000),
  scope: z.enum(['user', 'service']).default('user'),
  argsSchema: jsonObject,
  resultSchema: jsonObject,
  maxResultChars: z.number().int().min(100).max(200_000).default(12_000),
  enabled: z.boolean().default(true),
};

export const toolBody = z.object({ provider: z.string(), ...toolFields }).strict();
export type ToolBody = z.output<typeof toolBody>;

export const secretBody = z.object({ value: z.string() }).strict();

/** vortex.manifest.json: everything one client registers, applied idempotently. */
export const manifestBody = z
  .object({
    version: z.literal(1),
    client: z.string(),
    providers: z
      .array(
        z
          .object({
            key: z.string(),
            ...providerFields,
            tools: z.array(z.object({ name: z.string().regex(TOOL_NAME_PATTERN, 'tool name like "threads.get"'), ...toolFields }).strict()).default([]),
          })
          .strict(),
      )
      .default([]),
    agents: z.array(z.object({ key: z.string(), ...agentBody.shape }).strict()).default([]),
  })
  .strict();
export type Manifest = z.output<typeof manifestBody>;

export const testCallBody = z
  .object({ client: z.string(), subject: z.string().min(1).max(200), args: jsonObject.default({}) })
  .strict();
export type TestCallBody = z.output<typeof testCallBody>;

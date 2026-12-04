import type { agentCalls, agentInputs, agentTools, agents, toolProviders, tools } from '../../database/schema.js';

export type AgentRow = typeof agents.$inferSelect;
export type AgentInputRow = typeof agentInputs.$inferSelect;
type ToolRow = typeof tools.$inferSelect;
type ProviderRow = typeof toolProviders.$inferSelect;
/** Everything the runtime needs: inputs (+ tool key), on-demand tools (+ tool + provider), agent calls (+ child + its inputs). */
export type AgentWithInputs = AgentRow & {
  inputs: (AgentInputRow & { tool: { key: string } | null })[];
  tools: (typeof agentTools.$inferSelect & { tool: ToolRow & { provider: ProviderRow } })[];
  calls: (typeof agentCalls.$inferSelect & { child: AgentRow & { inputs: AgentInputRow[] } })[];
};

/** Artifact settings of a tool/agent mapping (absent = the result only goes to the model). */
export interface Surface {
  kind: string;
  idPath?: string;
}

export interface NormalizedAgentCall {
  agent: string;
  exposeAs: string;
  descriptionOverride: string | null;
  maxCalls: number;
  /** Omitted when not set, so older snapshots still compare equal. */
  surface?: Surface;
}

export interface NormalizedTool {
  tool: string;
  exposeAs: string;
  descriptionOverride: string | null;
  maxCalls: number;
  /** Omitted when not set, so older snapshots still compare equal. */
  surface?: Surface;
}

/** Normalized input (every field explicit, so diffs and snapshots are stable). */
export interface NormalizedInput {
  name: string;
  description: string | null;
  source: 'USER' | 'DEFAULT' | 'SYSTEM' | 'TOOL';
  schema: Record<string, unknown>;
  required: boolean;
  trust: 'TRUSTED' | 'UNTRUSTED';
  exposeToModel: boolean;
  maxChars: number;
  overridable: boolean;
  defaultValue: unknown;
  systemKey: 'now' | 'timezone' | null;
  tool: string | null;
  argsMapping: Record<string, unknown> | null;
}

/** Normalized agent definition: stored as revision snapshots, compared for "unchanged". */
export interface AgentMemory {
  maxTurns: number;
  maxTokens: number;
  retentionDays: number;
}

export interface AgentDocument {
  description: string;
  instructions: string;
  kind: 'TASK' | 'CHAT';
  /** CHAT only (null for TASK). */
  memory: AgentMemory | null;
  outputMode: 'JSON' | 'TEXT';
  delivery: 'response' | 'stream';
  outputSchema: Record<string, unknown> | null;
  fallbackOutput: unknown;
  model: { provider?: string; model?: string; temperature?: number; maxTokens?: number };
  limits: { maxRetries: number; timeoutMs: number; maxOutputChars: number; maxSteps: number; maxToolCallsPerStep: number; maxTotalTokens: number | null };
  enabled: boolean;
  inputs: NormalizedInput[];
  tools: NormalizedTool[];
  agents: NormalizedAgentCall[];
}

/** What the validator needs to know about a tool (from the DB or from a manifest being applied). */
export interface ToolInfo {
  key: string;
  argsSchema: Record<string, unknown>;
  resultSchema: Record<string, unknown>;
  enabled: boolean;
  providerEnabled: boolean;
  ownerClientId: number;
}

/** What the validator needs to know about another agent (from the DB or from a manifest being applied). */
export interface AgentInfo {
  key: string;
  kind: 'TASK' | 'CHAT';
  ownerClientId: number;
  enabled: boolean;
  description: string;
  inputs: { name: string; source: string; schema: Record<string, unknown>; required: boolean; description: string | null }[];
  outputMode: 'JSON' | 'TEXT';
  outputSchema: Record<string, unknown> | null;
  /** Keys of the agents it calls. */
  calls: string[];
}

/** Lookups for save-time validation (DB, or a manifest overlaid on the DB). */
export interface DefinitionLookup {
  tool(key: string): Promise<ToolInfo | undefined>;
  agent(key: string): Promise<AgentInfo | undefined>;
  /** Keys of agents whose current definition calls `key`. */
  callers(key: string): Promise<string[]>;
}

export interface AgentView extends AgentDocument {
  key: string;
  owner: string;
  revision: number;
  /** Exactly what a calling agent's model sees for this agent (default name, description + Takes/Returns, arguments). */
  asCallable: { description: string; parameters: Record<string, unknown> };
  createdAt: Date;
  updatedAt: Date;
}

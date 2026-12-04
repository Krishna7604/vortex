import type { Surface } from './agents.types.js';

/** Rows the graph is built from (current definitions, already loaded). */
export interface GraphSource {
  agents: {
    key: string;
    owner: string;
    kind: 'TASK' | 'CHAT';
    outputMode: 'JSON' | 'TEXT';
    delivery: 'response' | 'stream';
    enabled: boolean;
    revision: number;
    description: string;
    inputs: {
      name: string;
      description: string | null;
      source: 'USER' | 'DEFAULT' | 'SYSTEM' | 'TOOL';
      required: boolean;
      trust: 'TRUSTED' | 'UNTRUSTED';
      exposeToModel: boolean;
      systemKey: string | null;
      tool: string | null;
      argsMapping: Record<string, unknown> | null;
    }[];
    tools: { tool: string; exposeAs: string; maxCalls: number; surface: Surface | null }[];
    calls: { agent: string; exposeAs: string; maxCalls: number; surface: Surface | null }[];
  }[];
  tools: { key: string; owner: string; provider: string; scope: 'user' | 'service'; enabled: boolean; description: string }[];
  providers: { key: string; owner: string; kind: string; enabled: boolean }[];
}

export type GraphNode =
  | { id: string; type: 'agent'; key: string; owner: string; kind: 'TASK' | 'CHAT'; outputMode: 'JSON' | 'TEXT'; delivery: 'response' | 'stream'; enabled: boolean; revision: number; description: string }
  | {
      id: string;
      type: 'input';
      agent: string;
      name: string;
      source: 'USER' | 'DEFAULT' | 'SYSTEM' | 'TOOL';
      required: boolean;
      trust: 'TRUSTED' | 'UNTRUSTED';
      exposeToModel: boolean;
      systemKey: string | null;
      description: string | null;
    }
  | { id: string; type: 'tool'; key: string; owner: string; provider: string; scope: 'user' | 'service'; enabled: boolean; description: string }
  | { id: string; type: 'provider'; key: string; owner: string; kind: string; enabled: boolean }
  /** Referenced but not visible to this caller (another client's, or missing). */
  | { id: string; type: 'agent' | 'tool' | 'provider'; key: string; external: true };

/**
 * has_input: agent → its input. fetches: TOOL input → the tool called before the model.
 * depends_on: TOOL input → an input its argsMapping reads. uses_tool: agent → on-demand tool.
 * calls_agent: agent → agent it may call. hosted_by: tool → its provider.
 */
export type GraphEdgeType = 'has_input' | 'fetches' | 'depends_on' | 'uses_tool' | 'calls_agent' | 'hosted_by';

export interface GraphEdge {
  from: string;
  to: string;
  type: GraphEdgeType;
  exposeAs?: string;
  maxCalls?: number;
  surface?: Surface;
}

export interface DefinitionGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** Saved definitions that would fail now (something they use was disabled after saving). */
  warnings: { node: string; message: string }[];
  /** With a focus: the node, and the agents affected if it changes (everything that reaches it). */
  focus?: { node: string; affectedAgents: string[] };
}

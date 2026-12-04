export type LlmProviderName = 'bedrock' | 'openai' | 'openrouter' | 'zen';

/** A tool the model may call. `name` is what the model sees (an agent's exposeAs). */
export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema of the arguments object. */
  parameters: Record<string, unknown>;
}

/** A tool call requested by the model. `arguments` is the parsed object, or the raw string if it wasn't valid JSON. */
export interface ToolCall {
  id: string;
  name: string;
  arguments: unknown;
}

export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[] }
  /** Result of one tool call, answering the assistant's call with the same id. */
  | { role: 'tool'; toolCallId: string; name: string; content: string };

/**
 * What a provider can do and how it treats data:
 * - jsonMode: native "respond with JSON" switch (otherwise the prompt asks for JSON; output is validated either way)
 * - tools: Vortex supports native tool calling with this provider
 * - retention: 'none' = provider doesn't train on/keep prompts; 'may-train' (e.g. free tiers);
 *   'varies' (depends on the routed model). Only 'none' is allowed in production.
 */
export interface LlmCapabilities {
  jsonMode: boolean;
  tools: boolean;
  /** Native token streaming (otherwise the gateway emulates it with one chunk). */
  stream: boolean;
  retention: 'none' | 'may-train' | 'varies';
}

export interface ProviderRequest {
  messages: ChatMessage[];
  json: boolean;
  /** Offered tools (empty/undefined = no tool calling). */
  tools?: ToolSpec[];
  model: string;
  temperature: number;
  maxTokens: number;
  timeoutMs: number;
  /** Aborts the provider call (client disconnected / run cancelled). */
  signal?: AbortSignal;
}

export interface ProviderResponse {
  /** May be empty when the model only requested tool calls. */
  text: string;
  toolCalls: ToolCall[];
  model: string;
  promptTokens: number;
  completionTokens: number;
}

export interface LlmProvider {
  readonly name: LlmProviderName;
  readonly capabilities: LlmCapabilities;
  readonly defaultModel: string;
  isConfigured(): boolean;
  complete(req: ProviderRequest): Promise<ProviderResponse>;
  /** Streams text deltas through onText, resolves with the full response (incl. assembled tool calls). */
  stream?(req: ProviderRequest, onText: (text: string) => void): Promise<ProviderResponse>;
}

export interface CompleteRequest {
  messages: ChatMessage[];
  json: boolean;
  /** With tools, only providers whose capabilities.tools is true are used. */
  tools?: ToolSpec[];
  /** Pin one provider (an agent's model.provider). Otherwise the env chain is used. */
  provider?: LlmProviderName;
  /** Provider-specific model id; only with a pinned provider. */
  model?: string;
  temperature?: number;
  maxTokens?: number;
  /** Absolute deadline (epoch ms). */
  deadline: number;
  signal?: AbortSignal;
}

export interface CompleteResult extends ProviderResponse {
  provider: LlmProviderName;
  ms: number;
}

export interface ProviderInfo {
  name: LlmProviderName;
  configured: boolean;
  allowed: boolean;
  defaultModel: string;
  capabilities: LlmCapabilities;
}

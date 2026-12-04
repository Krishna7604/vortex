import type { ConfigService } from '@nestjs/config';
import { LlmError } from '../llm.errors.js';
import { postJson, postRaw, readChunks } from './http-json.js';
import type { ChatMessage, LlmCapabilities, LlmProvider, LlmProviderName, ProviderRequest, ProviderResponse, ToolCall } from '../types/llm.types.js';

export interface OpenAiCompatibleConfig {
  name: LlmProviderName;
  capabilities: LlmCapabilities;
  /** Env var names. */
  apiKeyEnv: string;
  modelEnv: string;
  baseUrlEnv?: string;
  defaultBaseUrl: string;
  defaultModel: string;
  extraHeaders?: Record<string, string>;
}

type WireMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[] }
  | { role: 'tool'; tool_call_id: string; content: string };

/** Our messages → OpenAI chat-completions messages. */
export function toOpenAiMessages(messages: ChatMessage[]): WireMessage[] {
  return messages.map((m): WireMessage => {
    if (m.role === 'tool') return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
    if (m.role === 'assistant' && m.toolCalls?.length) {
      return {
        role: 'assistant',
        content: m.content || null,
        tool_calls: m.toolCalls.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: typeof c.arguments === 'string' ? c.arguments : JSON.stringify(c.arguments) },
        })),
      };
    }
    return { role: m.role, content: m.content } as WireMessage;
  });
}

/** OpenAI tool_calls → ours (arguments parsed; raw string kept if not JSON). */
export function fromOpenAiToolCalls(raw: { id?: string; function?: { name?: string; arguments?: string } }[] | undefined): ToolCall[] {
  return (raw ?? []).map((c, i) => {
    const text = c.function?.arguments ?? '';
    let args: unknown = text;
    try {
      args = text ? JSON.parse(text) : {};
    } catch {
      /* keep the raw string; the runtime reports it back to the model */
    }
    return { id: c.id ?? `call_${i}`, name: c.function?.name ?? '', arguments: args };
  });
}

// Any OpenAI-compatible /chat/completions endpoint: OpenAI, OpenRouter, OpenCode
// Zen, and (via OPENAI_BASE_URL) self-hosted vLLM/Ollama/LiteLLM.
export class OpenAiCompatibleProvider implements LlmProvider {
  readonly name: LlmProviderName;
  readonly capabilities: LlmCapabilities;

  constructor(
    private readonly cfg: OpenAiCompatibleConfig,
    private readonly config: ConfigService,
  ) {
    this.name = cfg.name;
    this.capabilities = cfg.capabilities;
  }

  private get apiKey(): string | undefined {
    return this.config.get<string>(this.cfg.apiKeyEnv) || undefined;
  }

  get defaultModel(): string {
    return this.config.get<string>(this.cfg.modelEnv) || this.cfg.defaultModel;
  }

  isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  private endpoint(): { url: string; headers: Record<string, string> } {
    const apiKey = this.apiKey;
    if (!apiKey) throw new LlmError(`${this.name} not configured (${this.cfg.apiKeyEnv})`);
    const baseUrl = ((this.cfg.baseUrlEnv && this.config.get<string>(this.cfg.baseUrlEnv)) || this.cfg.defaultBaseUrl).replace(/\/+$/, '');
    return { url: `${baseUrl}/chat/completions`, headers: { authorization: `Bearer ${apiKey}`, ...this.cfg.extraHeaders } };
  }

  private body(req: ProviderRequest): Record<string, unknown> {
    return {
      model: req.model,
      messages: toOpenAiMessages(req.messages),
      temperature: req.temperature,
      max_tokens: req.maxTokens,
      ...(req.json && this.capabilities.jsonMode ? { response_format: { type: 'json_object' } } : {}),
      ...(req.tools?.length
        ? { tools: req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })), tool_choice: 'auto' }
        : {}),
    };
  }

  async complete(req: ProviderRequest): Promise<ProviderResponse> {
    const { url, headers } = this.endpoint();
    const data = (await postJson(url, headers, this.body(req), req.timeoutMs, req.signal)) as {
      choices?: { message?: { content?: string | null; tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[] } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
      model?: string;
    };
    const message = data.choices?.[0]?.message;
    const text = message?.content ?? '';
    const toolCalls = fromOpenAiToolCalls(message?.tool_calls);
    if (!text && toolCalls.length === 0) throw new LlmError('empty response');
    return {
      text,
      toolCalls,
      model: data.model ?? req.model,
      promptTokens: data.usage?.prompt_tokens ?? 0,
      completionTokens: data.usage?.completion_tokens ?? 0,
    };
  }

  // SSE: "data: {chunk}" lines, "data: [DONE]" at the end. Text deltas go to onText; tool calls
  // arrive as fragments keyed by index (id/name first, then argument string pieces) and are assembled.
  async stream(req: ProviderRequest, onText: (text: string) => void): Promise<ProviderResponse> {
    const { url, headers } = this.endpoint();
    const res = await postRaw(url, headers, { ...this.body(req), stream: true, stream_options: { include_usage: true } }, req.timeoutMs, req.signal);
    const acc = new OpenAiStreamAccumulator(onText);
    const decoder = new TextDecoder();
    let buf = '';
    await readChunks(
      res,
      (chunk) => {
        buf += decoder.decode(chunk, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
          acc.line(buf.slice(0, nl).trim());
          buf = buf.slice(nl + 1);
        }
      },
      req.timeoutMs,
      req.signal,
    );
    if (buf.trim()) acc.line(buf.trim());
    const out = acc.result(req.model);
    if (!out.text && out.toolCalls.length === 0) throw new LlmError('empty response');
    return out;
  }
}

/** Accumulates an OpenAI chat-completions SSE stream (exported for tests). */
export class OpenAiStreamAccumulator {
  private text = '';
  private model?: string;
  private usage = { promptTokens: 0, completionTokens: 0 };
  private calls = new Map<number, { id?: string; name?: string; args: string }>();

  constructor(private readonly onText: (text: string) => void) {}

  line(line: string): void {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    let chunk: {
      model?: string;
      choices?: { delta?: { content?: string | null; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
      error?: { message?: string };
    };
    try {
      chunk = JSON.parse(data);
    } catch {
      return;
    }
    if (chunk.error) throw new LlmError(`stream error: ${chunk.error.message ?? 'unknown'}`);
    this.model = chunk.model ?? this.model;
    if (chunk.usage) this.usage = { promptTokens: chunk.usage.prompt_tokens ?? 0, completionTokens: chunk.usage.completion_tokens ?? 0 };
    const delta = chunk.choices?.[0]?.delta;
    if (delta?.content) {
      this.text += delta.content;
      this.onText(delta.content);
    }
    for (const tc of delta?.tool_calls ?? []) {
      const i = tc.index ?? 0;
      const cur = this.calls.get(i) ?? { args: '' };
      if (tc.id) cur.id = tc.id;
      if (tc.function?.name) cur.name = tc.function.name;
      if (tc.function?.arguments) cur.args += tc.function.arguments;
      this.calls.set(i, cur);
    }
  }

  result(fallbackModel: string): ProviderResponse {
    const toolCalls = fromOpenAiToolCalls(
      [...this.calls.entries()].sort(([a], [b]) => a - b).map(([, c]) => ({ id: c.id, function: { name: c.name, arguments: c.args } })),
    );
    return { text: this.text, toolCalls, model: this.model ?? fallbackModel, ...this.usage };
  }
}

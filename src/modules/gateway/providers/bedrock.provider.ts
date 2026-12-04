import type { ConfigService } from '@nestjs/config';
import { LlmError } from '../llm.errors.js';
import { postJson, postRaw, readChunks } from './http-json.js';
import { parseEventStreamFrames } from './event-stream.js';
import { BEDROCK_DEFAULT_MODEL, BEDROCK_DEFAULT_REGION } from '../constants/llm.constants.js';
import type { ChatMessage, LlmCapabilities, LlmProvider, ProviderRequest, ProviderResponse, ToolCall } from '../types/llm.types.js';

type Block =
  | { text: string }
  | { toolUse: { toolUseId: string; name: string; input: unknown } }
  | { toolResult: { toolUseId: string; content: { text: string }[] } };

/**
 * Our messages → Converse messages. Converse has no 'tool' role: tool results are
 * toolResult blocks in a USER message, and all results answering one assistant
 * turn must be in a single user message (roles must alternate).
 */
export function toConverseMessages(messages: ChatMessage[]): { system: { text: string }[]; messages: { role: 'user' | 'assistant'; content: Block[] }[] } {
  const system: { text: string }[] = [];
  const out: { role: 'user' | 'assistant'; content: Block[] }[] = [];
  for (const m of messages) {
    if (m.role === 'system') {
      system.push({ text: m.content });
    } else if (m.role === 'tool') {
      const block: Block = { toolResult: { toolUseId: m.toolCallId, content: [{ text: m.content }] } };
      const last = out.at(-1);
      if (last?.role === 'user' && last.content.every((b) => 'toolResult' in b)) last.content.push(block);
      else out.push({ role: 'user', content: [block] });
    } else if (m.role === 'assistant') {
      const content: Block[] = [];
      if (m.content) content.push({ text: m.content });
      for (const c of m.toolCalls ?? []) {
        // Converse needs an object; a malformed (string) argument is sent as an empty object.
        const input = c.arguments && typeof c.arguments === 'object' ? c.arguments : {};
        content.push({ toolUse: { toolUseId: c.id, name: c.name, input } });
      }
      out.push({ role: 'assistant', content });
    } else {
      out.push({ role: 'user', content: [{ text: m.content }] });
    }
  }
  return { system, messages: out };
}

// Amazon Bedrock Converse API with a long-term API key (Authorization: Bearer).
// Converse has no JSON-mode switch: the prompt asks for JSON and the runtime validates.
export class BedrockProvider implements LlmProvider {
  readonly name = 'bedrock' as const;
  readonly capabilities: LlmCapabilities = { jsonMode: false, tools: true, stream: true, retention: 'none' };

  constructor(private readonly config: ConfigService) {}

  private get apiKey(): string | undefined {
    return this.config.get<string>('BEDROCK_API_KEY') || undefined;
  }

  get defaultModel(): string {
    return this.config.get<string>('BEDROCK_MODEL') || BEDROCK_DEFAULT_MODEL;
  }

  isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  private target(req: ProviderRequest, op: 'converse' | 'converse-stream'): { url: string; headers: Record<string, string>; body: unknown } {
    const apiKey = this.apiKey;
    if (!apiKey) throw new LlmError('bedrock not configured (BEDROCK_API_KEY)');
    const region = this.config.get<string>('BEDROCK_REGION') || BEDROCK_DEFAULT_REGION;
    const { system, messages } = toConverseMessages(req.messages);
    return {
      url: `https://bedrock-runtime.${region}.amazonaws.com/model/${encodeURIComponent(req.model)}/${op}`,
      headers: { authorization: `Bearer ${apiKey}` },
      body: {
        ...(system.length ? { system } : {}),
        messages,
        inferenceConfig: { maxTokens: req.maxTokens, temperature: req.temperature },
        ...(req.tools?.length
          ? { toolConfig: { tools: req.tools.map((t) => ({ toolSpec: { name: t.name, description: t.description, inputSchema: { json: t.parameters } } })) } }
          : {}),
      },
    };
  }

  async complete(req: ProviderRequest): Promise<ProviderResponse> {
    const { url, headers, body } = this.target(req, 'converse');
    const data = (await postJson(url, headers, body, req.timeoutMs, req.signal)) as {
      output?: { message?: { content?: { text?: string; toolUse?: { toolUseId?: string; name?: string; input?: unknown } }[] } };
      usage?: { inputTokens?: number; outputTokens?: number };
    };
    const blocks = data.output?.message?.content ?? [];
    const text = blocks.map((b) => b.text ?? '').join('');
    const toolCalls: ToolCall[] = blocks
      .filter((b) => b.toolUse)
      .map((b, i) => ({ id: b.toolUse!.toolUseId ?? `tooluse_${i}`, name: b.toolUse!.name ?? '', arguments: b.toolUse!.input ?? {} }));
    if (!text && toolCalls.length === 0) throw new LlmError('empty response');
    return { text, toolCalls, model: req.model, promptTokens: data.usage?.inputTokens ?? 0, completionTokens: data.usage?.outputTokens ?? 0 };
  }

  // converse-stream: binary event-stream frames. Text deltas → onText; toolUse blocks arrive as a
  // contentBlockStart (id, name) followed by input JSON fragments, assembled per block index.
  async stream(req: ProviderRequest, onText: (text: string) => void): Promise<ProviderResponse> {
    const { url, headers, body } = this.target(req, 'converse-stream');
    const res = await postRaw(url, { ...headers, accept: 'application/vnd.amazon.eventstream' }, body, req.timeoutMs, req.signal);
    const acc = new BedrockStreamAccumulator(onText);
    let buf: Uint8Array = new Uint8Array(0);
    await readChunks(
      res,
      (chunk) => {
        const next = new Uint8Array(buf.length + chunk.length);
        next.set(buf);
        next.set(chunk, buf.length);
        const { frames, rest } = parseEventStreamFrames(next);
        buf = rest;
        for (const f of frames) acc.frame(f.eventType, f.messageType, f.exceptionType, f.payload);
      },
      req.timeoutMs,
      req.signal,
    );
    const out = acc.result(req.model);
    if (!out.text && out.toolCalls.length === 0) throw new LlmError('empty response');
    return out;
  }
}

/** Accumulates Bedrock converse-stream events (exported for tests). */
export class BedrockStreamAccumulator {
  private text = '';
  private usage = { promptTokens: 0, completionTokens: 0 };
  private blocks = new Map<number, { id: string; name: string; input: string }>();
  private readonly dec = new TextDecoder();

  constructor(private readonly onText: (text: string) => void) {}

  frame(eventType: string, messageType: string, exceptionType: string, payload: Uint8Array): void {
    const json = () => JSON.parse(this.dec.decode(payload)) as Record<string, unknown>;
    if (messageType !== 'event') {
      let message = '';
      try {
        message = String((json() as { message?: unknown }).message ?? '');
      } catch {
        /* ignore */
      }
      throw new LlmError(`stream ${exceptionType || messageType}${message ? `: ${message.slice(0, 200)}` : ''}`);
    }
    if (eventType === 'contentBlockStart') {
      const e = json() as { contentBlockIndex?: number; start?: { toolUse?: { toolUseId?: string; name?: string } } };
      const tu = e.start?.toolUse;
      if (tu) this.blocks.set(e.contentBlockIndex ?? 0, { id: tu.toolUseId ?? '', name: tu.name ?? '', input: '' });
    } else if (eventType === 'contentBlockDelta') {
      const e = json() as { contentBlockIndex?: number; delta?: { text?: string; toolUse?: { input?: string } } };
      if (e.delta?.text) {
        this.text += e.delta.text;
        this.onText(e.delta.text);
      } else if (e.delta?.toolUse?.input !== undefined) {
        const b = this.blocks.get(e.contentBlockIndex ?? 0);
        if (b) b.input += e.delta.toolUse.input;
      }
    } else if (eventType === 'metadata') {
      const e = json() as { usage?: { inputTokens?: number; outputTokens?: number } };
      this.usage = { promptTokens: e.usage?.inputTokens ?? 0, completionTokens: e.usage?.outputTokens ?? 0 };
    }
  }

  result(model: string): ProviderResponse {
    const toolCalls: ToolCall[] = [...this.blocks.entries()]
      .sort(([a], [b]) => a - b)
      .map(([i, b]) => {
        let args: unknown = b.input;
        try {
          args = b.input ? JSON.parse(b.input) : {};
        } catch {
          /* keep raw; the runtime reports it to the model */
        }
        return { id: b.id || `tooluse_${i}`, name: b.name, arguments: args };
      });
    return { text: this.text, toolCalls, model, ...this.usage };
  }
}

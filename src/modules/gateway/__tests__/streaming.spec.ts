import { OpenAiStreamAccumulator } from '../providers/openai-compatible.provider.js';
import { BedrockStreamAccumulator } from '../providers/bedrock.provider.js';
import { encodeEventStreamFrame, parseEventStreamFrames } from '../providers/event-stream.js';
import { LlmGatewayService } from '../services/llm-gateway.service.js';
import { LlmStreamBrokenError } from '../llm.errors.js';

const enc = new TextEncoder();

describe('OpenAI stream accumulator', () => {
  it('streams text deltas, assembles tool calls from fragments, reads usage', () => {
    const out: string[] = [];
    const acc = new OpenAiStreamAccumulator((t) => out.push(t));
    for (const l of [
      'data: {"model":"m1","choices":[{"delta":{"content":"Hel"}}]}',
      'data: {"choices":[{"delta":{"content":"lo"}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"find","arguments":"{\\"q\\":"}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"bank\\"}"}}]}}]}',
      'data: {"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":3}}',
      'data: [DONE]',
    ]) acc.line(l);
    expect(out).toEqual(['Hel', 'lo']);
    expect(acc.result('fallback')).toEqual({ text: 'Hello', model: 'm1', promptTokens: 7, completionTokens: 3, toolCalls: [{ id: 'c1', name: 'find', arguments: { q: 'bank' } }] });
  });

  it('surfaces an in-stream error', () => {
    expect(() => new OpenAiStreamAccumulator(() => undefined).line('data: {"error":{"message":"overloaded"}}')).toThrow('overloaded');
  });
});

describe('Bedrock event-stream', () => {
  it('parses frames split across chunks', () => {
    const a = encodeEventStreamFrame('contentBlockDelta', enc.encode('{"delta":{"text":"Hi"}}'));
    const b = encodeEventStreamFrame('messageStop', enc.encode('{}'));
    const all = new Uint8Array([...a, ...b]);
    const first = parseEventStreamFrames(all.subarray(0, a.length + 5));
    expect(first.frames.map((f) => f.eventType)).toEqual(['contentBlockDelta']);
    const second = parseEventStreamFrames(new Uint8Array([...first.rest, ...all.subarray(a.length + 5)]));
    expect(second.frames.map((f) => f.eventType)).toEqual(['messageStop']);
  });

  it('accumulates text and toolUse input fragments; exceptions throw', () => {
    const out: string[] = [];
    const acc = new BedrockStreamAccumulator((t) => out.push(t));
    const feed = (type: string, payload: object, messageType = 'event') => acc.frame(type, messageType, messageType === 'event' ? '' : 'throttlingException', enc.encode(JSON.stringify(payload)));
    feed('contentBlockDelta', { contentBlockIndex: 0, delta: { text: 'Let me check.' } });
    feed('contentBlockStart', { contentBlockIndex: 1, start: { toolUse: { toolUseId: 't1', name: 'find' } } });
    feed('contentBlockDelta', { contentBlockIndex: 1, delta: { toolUse: { input: '{"q":' } } });
    feed('contentBlockDelta', { contentBlockIndex: 1, delta: { toolUse: { input: '"x"}' } } });
    feed('metadata', { usage: { inputTokens: 9, outputTokens: 4 } });
    expect(out).toEqual(['Let me check.']);
    expect(acc.result('m')).toEqual({ text: 'Let me check.', model: 'm', promptTokens: 9, completionTokens: 4, toolCalls: [{ id: 't1', name: 'find', arguments: { q: 'x' } }] });
    expect(() => feed('', { message: 'Too many requests' }, 'exception')).toThrow('throttlingException: Too many requests');
  });
});

describe('LlmGatewayService.completeStream', () => {
  const gateway = () =>
    new LlmGatewayService({ get: (k: string) => ({ LLM_PROVIDER: 'openai', LLM_FALLBACK_PROVIDERS: 'bedrock', OPENAI_API_KEY: 'k', BEDROCK_API_KEY: 'k' })[k] } as never);
  const req = () => ({ messages: [], json: false, deadline: Date.now() + 5000 });

  it('falls back when the first provider fails before any byte', async () => {
    const g = gateway();
    const [openai, bedrock] = g.chain();
    vi.spyOn(openai, 'stream').mockRejectedValue(new Error('HTTP 500'));
    vi.spyOn(bedrock, 'stream').mockImplementation(async (_r, onText) => {
      onText('from bedrock');
      return { text: 'from bedrock', toolCalls: [], model: 'b', promptTokens: 1, completionTokens: 1 };
    });
    const seen: string[] = [];
    const res = await g.completeStream(req(), (t) => seen.push(t));
    expect(res.provider).toBe('bedrock');
    expect(seen).toEqual(['from bedrock']);
  });

  it('never falls back after the first byte (the caller already showed it)', async () => {
    const g = gateway();
    const [openai, bedrock] = g.chain();
    vi.spyOn(openai, 'stream').mockImplementation(async (_r, onText) => {
      onText('partial');
      throw new Error('connection reset');
    });
    const bedrockStream = vi.spyOn(bedrock, 'stream');
    await expect(g.completeStream(req(), () => undefined)).rejects.toBeInstanceOf(LlmStreamBrokenError);
    expect(bedrockStream).not.toHaveBeenCalled();
  });
});

import { fromOpenAiToolCalls, OpenAiCompatibleProvider, toOpenAiMessages } from '../providers/openai-compatible.provider.js';
import { BedrockProvider, toConverseMessages } from '../providers/bedrock.provider.js';
import type { ChatMessage } from '../types/llm.types.js';

const convo: ChatMessage[] = [
  { role: 'system', content: 'sys' },
  { role: 'user', content: '<data>{}</data>' },
  { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'search_mail', arguments: { keywords: ['bank'] } }, { id: 'c2', name: 'read_thread', arguments: { threadId: 5 } }] },
  { role: 'tool', toolCallId: 'c1', name: 'search_mail', content: '{"threads":[]}' },
  { role: 'tool', toolCallId: 'c2', name: 'read_thread', content: '{"subject":"x"}' },
];

afterEach(() => vi.restoreAllMocks());

describe('OpenAI-compatible mapping', () => {
  it('assistant tool calls and tool results use the chat-completions shapes', () => {
    const out = toOpenAiMessages(convo);
    expect(out[2]).toEqual({
      role: 'assistant',
      content: null,
      tool_calls: [
        { id: 'c1', type: 'function', function: { name: 'search_mail', arguments: '{"keywords":["bank"]}' } },
        { id: 'c2', type: 'function', function: { name: 'read_thread', arguments: '{"threadId":5}' } },
      ],
    });
    expect(out[3]).toEqual({ role: 'tool', tool_call_id: 'c1', content: '{"threads":[]}' });
  });

  it('parses tool call arguments; keeps a raw string when it is not JSON', () => {
    expect(fromOpenAiToolCalls([{ id: 'a', function: { name: 'x', arguments: '{"q":1}' } }, { id: 'b', function: { name: 'y', arguments: '{oops' } }])).toEqual([
      { id: 'a', name: 'x', arguments: { q: 1 } },
      { id: 'b', name: 'y', arguments: '{oops' },
    ]);
  });

  it('a tool-call-only reply (no text) is a valid response; tools are sent with tool_choice auto', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [{ id: 'c1', function: { name: 'search_mail', arguments: '{}' } }] } }] }), { status: 200 }),
    );
    const p = new OpenAiCompatibleProvider(
      { name: 'openai', capabilities: { jsonMode: true, tools: true, stream: true, retention: 'none' }, apiKeyEnv: 'K', modelEnv: 'M', defaultBaseUrl: 'http://x/v1', defaultModel: 'm' },
      { get: (k: string) => (k === 'K' ? 'key' : undefined) } as never,
    );
    const res = await p.complete({ messages: convo.slice(0, 2), json: false, tools: [{ name: 'search_mail', description: 'd', parameters: { type: 'object' } }], model: 'm', temperature: 0, maxTokens: 10, timeoutMs: 1000 });
    expect(res.toolCalls).toEqual([{ id: 'c1', name: 'search_mail', arguments: {} }]);
    const body = JSON.parse((fetchSpy.mock.calls[0][1] as RequestInit).body as string);
    expect(body.tools[0]).toEqual({ type: 'function', function: { name: 'search_mail', description: 'd', parameters: { type: 'object' } } });
    expect(body.tool_choice).toBe('auto');
  });
});

describe('Bedrock Converse mapping', () => {
  it('system separated; tool uses as blocks; all tool results grouped into ONE user message', () => {
    const { system, messages } = toConverseMessages(convo);
    expect(system).toEqual([{ text: 'sys' }]);
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(messages[1].content).toEqual([
      { toolUse: { toolUseId: 'c1', name: 'search_mail', input: { keywords: ['bank'] } } },
      { toolUse: { toolUseId: 'c2', name: 'read_thread', input: { threadId: 5 } } },
    ]);
    expect(messages[2].content).toEqual([
      { toolResult: { toolUseId: 'c1', content: [{ text: '{"threads":[]}' }] } },
      { toolResult: { toolUseId: 'c2', content: [{ text: '{"subject":"x"}' }] } },
    ]);
  });

  it('reads toolUse blocks from the response and sends toolConfig', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ output: { message: { content: [{ text: 'Let me look.' }, { toolUse: { toolUseId: 't1', name: 'search_mail', input: { keywords: ['x'] } } }] } }, usage: { inputTokens: 5, outputTokens: 2 } }), { status: 200 }),
    );
    const p = new BedrockProvider({ get: (k: string) => (k === 'BEDROCK_API_KEY' ? 'key' : undefined) } as never);
    const res = await p.complete({ messages: convo.slice(0, 2), json: false, tools: [{ name: 'search_mail', description: 'd', parameters: { type: 'object' } }], model: 'm', temperature: 0, maxTokens: 10, timeoutMs: 1000 });
    expect(res).toMatchObject({ text: 'Let me look.', toolCalls: [{ id: 't1', name: 'search_mail', arguments: { keywords: ['x'] } }] });
    const body = JSON.parse((fetchSpy.mock.calls[0][1] as RequestInit).body as string);
    expect(body.toolConfig.tools[0]).toEqual({ toolSpec: { name: 'search_mail', description: 'd', inputSchema: { json: { type: 'object' } } } });
  });
});

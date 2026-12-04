import { buildMemory, estimateTokens, turnMessages } from '../services/session-memory.js';
import type { DecodedEvent } from '../types/sessions.types.js';

let seq = 0;
const ev = (type: DecodedEvent['type'], data: Record<string, unknown> | null, meta: Partial<DecodedEvent> = {}): DecodedEvent => ({
  seq: ++seq,
  type,
  name: null,
  callId: null,
  subRunId: null,
  status: null,
  createdAt: new Date(0),
  data,
  ...meta,
});
const simple = (q: string, a: string) => [ev('user_message', { content: q }), ev('assistant_message', { content: a })];

describe('session memory', () => {
  it('rebuilds a turn with a parallel tool + agent round exactly as the model saw it', () => {
    const msgs = turnMessages([
      ev('user_message', { content: 'Summarize mail from Ravi' }),
      ev('tool_call', { tool: 'acme.search', arguments: { from: 'ravi' } }, { name: 'find', callId: 'c1' }),
      ev('agent_call', { agent: 'acme.sum', arguments: { threadId: 7 } }, { name: 'summarize', callId: 'c2' }),
      // results arrive in any order; replay keeps call order
      ev('agent_result', { content: 'Invoice due Friday.', output: 'Invoice due Friday.' }, { name: 'summarize', callId: 'c2', status: 'SUCCEEDED' }),
      ev('tool_result', { content: '{"threads":[7]}' }, { name: 'find', callId: 'c1', status: 'ok' }),
      ev('assistant_message', { content: 'Ravi needs the invoice by Friday.' }),
    ]);
    expect(msgs).toEqual([
      { role: 'user', content: 'Summarize mail from Ravi' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [
          { id: 'c1', name: 'find', arguments: { from: 'ravi' } },
          { id: 'c2', name: 'summarize', arguments: { threadId: 7 } },
        ],
      },
      { role: 'tool', toolCallId: 'c1', name: 'find', content: '{"threads":[7]}' },
      { role: 'tool', toolCallId: 'c2', name: 'summarize', content: 'Invoice due Friday.' },
      { role: 'assistant', content: 'Ravi needs the invoice by Friday.' },
    ]);
  });

  it('splits sequential rounds and drops calls that never got a result', () => {
    const msgs = turnMessages([
      ev('user_message', { content: 'q' }),
      ev('tool_call', { arguments: {} }, { name: 'a', callId: 'x1' }),
      ev('tool_result', { content: 'r1' }, { name: 'a', callId: 'x1' }),
      ev('tool_call', { arguments: {} }, { name: 'b', callId: 'x2' }),
      ev('tool_call', { arguments: {} }, { name: 'c', callId: 'x3' }),
      ev('tool_result', { content: 'r2' }, { name: 'b', callId: 'x2' }),
      ev('assistant_message', { content: 'done' }),
    ])!;
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant', 'tool', 'assistant']);
    expect((msgs[3] as { toolCalls: { id: string }[] }).toolCalls.map((c) => c.id)).toEqual(['x2']);
  });

  it('skips turns it cannot replay (unreadable, or no answer)', () => {
    expect(turnMessages([ev('user_message', null), ev('assistant_message', { content: 'a' })])).toBeNull();
    expect(turnMessages([ev('user_message', { content: 'q' }), ev('error', { status: 'FAILED' })])).toBeNull();
  });

  it('keeps the newest whole turns that fit in maxTokens', () => {
    const turns = [simple('one', 'x'.repeat(400)), simple('two', 'short'), simple('three', 'short')];
    const all = buildMemory(turns, 10_000);
    expect(all.filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['one', 'two', 'three']);
    // The first turn (~100 tokens) no longer fits: older turns drop out first.
    const tight = buildMemory(turns, estimateTokens(turnMessages(turns[1])!) * 2 + 5);
    expect(tight.filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['two', 'three']);
  });
});

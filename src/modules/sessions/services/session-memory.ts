import type { ChatMessage, ToolCall } from '../../gateway/types/llm.types.js';
import { CHARS_PER_TOKEN } from '../constants/sessions.constants.js';
import type { DecodedEvent } from '../types/sessions.types.js';

// The memory window: earlier SUCCEEDED turns, rebuilt from the transcript into the chat messages the
// model originally saw, including tool/agent rounds (assistant tool calls + their results), so a
// follow-up like "summarize the second one" can use earlier results. Pure: no I/O.

/** One turn's events → its chat messages; null if the turn can't be replayed (unreadable or malformed). */
export function turnMessages(events: DecodedEvent[]): ChatMessage[] | null {
  const out: ChatMessage[] = [];
  // One model round = the calls it asked for (one assistant message) + one result per call.
  let round: { calls: ToolCall[]; results: Map<string, { name: string; content: string }> } | null = null;
  const flush = () => {
    if (!round) return;
    const answered = round.calls.filter((c) => round!.results.has(c.id));
    if (answered.length) {
      out.push({ role: 'assistant', content: '', toolCalls: answered });
      for (const c of answered) {
        const r = round.results.get(c.id)!;
        out.push({ role: 'tool', toolCallId: c.id, name: r.name, content: r.content });
      }
    }
    round = null;
  };

  for (const e of events) {
    if (e.data === null) return null;
    switch (e.type) {
      case 'user_message':
        flush();
        out.push({ role: 'user', content: String(e.data.content ?? '') });
        break;
      case 'tool_call':
      case 'agent_call':
        // A call after results starts the next round.
        if (round && round.results.size > 0) flush();
        round ??= { calls: [], results: new Map() };
        if (e.callId && e.name) round.calls.push({ id: e.callId, name: e.name, arguments: e.data.arguments ?? {} });
        break;
      case 'tool_result':
      case 'agent_result':
        if (round && e.callId) round.results.set(e.callId, { name: e.name ?? '', content: String(e.data.content ?? '') });
        break;
      case 'assistant_message':
        flush();
        out.push({ role: 'assistant', content: String(e.data.content ?? '') });
        break;
      default: // error / cancelled / artifact: not part of what the model saw (an artifact's data is in its *_result)
        break;
    }
  }
  flush();
  // A replayable turn starts with the user and ends with the assistant's answer.
  if (out[0]?.role !== 'user' || out.at(-1)?.role !== 'assistant' || (out.at(-1) as { toolCalls?: unknown[] }).toolCalls?.length) return null;
  return out;
}

export function estimateTokens(messages: ChatMessage[]): number {
  let chars = 0;
  for (const m of messages) {
    chars += m.content.length;
    if (m.role === 'assistant' && m.toolCalls) for (const c of m.toolCalls) chars += c.name.length + JSON.stringify(c.arguments).length;
  }
  return Math.ceil(chars / CHARS_PER_TOKEN);
}

/**
 * `turns`: oldest first. Keeps the newest turns that fit in `maxTokens` (a turn is kept whole or
 * dropped whole, so tool calls never lose their results); older turns drop out first.
 */
export function buildMemory(turns: DecodedEvent[][], maxTokens: number): ChatMessage[] {
  const kept: ChatMessage[][] = [];
  let budget = maxTokens;
  for (let i = turns.length - 1; i >= 0; i--) {
    const messages = turnMessages(turns[i]);
    if (!messages) continue;
    const cost = estimateTokens(messages);
    if (cost > budget) break;
    budget -= cost;
    kept.unshift(messages);
  }
  return kept.flat();
}

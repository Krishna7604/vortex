import { renderTemplate } from '../../agents/definition/template.js';
import { CHAT_PREAMBLE, DATA_BLOCK_PREAMBLE, JSON_CONTRACT, TEXT_CONTRACT, TOOLS_PREAMBLE } from '../constants/runtime.constants.js';
import type { ChatMessage } from '../../gateway/types/llm.types.js';

// Trust boundary (plan § 5): only TRUSTED inputs are rendered into the system
// instructions; everything exposed to the model goes in a <data> block in the
// user message, which the system prompt declares untrusted.
export function assemblePrompt(opts: {
  instructions: string;
  trusted: Record<string, unknown>;
  data: Record<string, unknown>;
  outputMode: 'JSON' | 'TEXT';
  outputSchema: object | null;
  /** True when the agent offers on-demand tools. */
  hasTools?: boolean;
}): ChatMessage[] {
  const system = [
    DATA_BLOCK_PREAMBLE,
    ...(opts.hasTools ? [TOOLS_PREAMBLE] : []),
    renderTemplate(opts.instructions, opts.trusted),
    opts.outputMode === 'JSON' ? JSON_CONTRACT(opts.outputSchema ?? {}) : TEXT_CONTRACT,
  ].join('\n\n');
  return [
    { role: 'system', content: system },
    { role: 'user', content: `<data>\n${JSON.stringify(opts.data, null, 2)}\n</data>` },
  ];
}

/**
 * CHAT turn: system prompt (same trust rules), the memory window as real chat turns, then the new
 * user message. Exposed inputs (if any) go in a <data> block at the start of that message.
 */
export function assembleChatPrompt(opts: {
  instructions: string;
  trusted: Record<string, unknown>;
  data: Record<string, unknown>;
  hasTools?: boolean;
  history: ChatMessage[];
  message: string;
}): ChatMessage[] {
  const system = [CHAT_PREAMBLE, ...(opts.hasTools ? [TOOLS_PREAMBLE] : []), renderTemplate(opts.instructions, opts.trusted), TEXT_CONTRACT].join('\n\n');
  const data = Object.keys(opts.data).length ? `<data>\n${JSON.stringify(opts.data, null, 2)}\n</data>\n\n` : '';
  // Earlier tool/agent rounds can only be replayed while the agent offers tools (Bedrock rejects
  // tool blocks without a tool config); otherwise the plain user/assistant text remains.
  const history = opts.hasTools ? opts.history : opts.history.filter((m) => m.role !== 'tool' && !(m.role === 'assistant' && m.toolCalls?.length));
  return [{ role: 'system', content: system }, ...history, { role: 'user', content: `${data}${opts.message}` }];
}

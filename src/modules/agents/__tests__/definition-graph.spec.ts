import { buildGraph, focusGraph } from '../definition/definition-graph.js';
import type { GraphSource } from '../types/graph.types.js';

const agent = (key: string, over: Partial<GraphSource['agents'][number]> = {}): GraphSource['agents'][number] => ({
  key,
  owner: 'mm',
  kind: 'TASK',
  outputMode: 'TEXT',
  delivery: 'response',
  enabled: true,
  revision: 1,
  description: `Agent ${key}.`,
  inputs: [],
  tools: [],
  calls: [],
  ...over,
});
const input = (name: string, over: Partial<GraphSource['agents'][number]['inputs'][number]> = {}) => ({
  name,
  description: null,
  source: 'USER' as const,
  required: true,
  trust: 'UNTRUSTED' as const,
  exposeToModel: true,
  systemKey: null,
  tool: null,
  argsMapping: null,
  ...over,
});

// chat → (calls) summarizer → (TOOL input "thread" fetches) mm.threads.get, which depends on input threadId
// chat → (uses, surfaced) mm.search; other agent "lonely" uses nothing; mm.search's provider is disabled.
const source: GraphSource = {
  providers: [
    { key: 'mm', owner: 'mm', kind: 'http', enabled: true },
    { key: 'mm-crm', owner: 'mm', kind: 'http', enabled: false },
  ],
  tools: [
    { key: 'mm.threads.get', owner: 'mm', provider: 'mm', scope: 'user', enabled: true, description: 'Gets a thread.' },
    { key: 'mm-crm.search', owner: 'mm', provider: 'mm-crm', scope: 'user', enabled: true, description: 'Searches.' },
  ],
  agents: [
    agent('mm.chat', {
      kind: 'CHAT',
      tools: [{ tool: 'mm-crm.search', exposeAs: 'search', maxCalls: 3, surface: { kind: 'mm.messages', idPath: '$.ids[*]' } }],
      calls: [{ agent: 'mm.summarizer', exposeAs: 'summarize', maxCalls: 2, surface: null }],
    }),
    agent('mm.summarizer', {
      inputs: [input('threadId'), input('thread', { source: 'TOOL', tool: 'mm.threads.get', argsMapping: { id: { $from: 'input.threadId' }, n: 1 } })],
    }),
    agent('mm.lonely'),
  ],
};

describe('definition graph', () => {
  const g = buildGraph(source);
  const has = (from: string, to: string, type: string) => g.edges.some((e) => e.from === from && e.to === to && e.type === type);

  it('has a node per agent, input, tool and provider, and typed edges between them', () => {
    expect(g.nodes.map((n) => n.id)).toEqual([
      'agent:mm.chat',
      'agent:mm.lonely',
      'agent:mm.summarizer',
      'input:mm.summarizer#thread',
      'input:mm.summarizer#threadId',
      'provider:mm',
      'provider:mm-crm',
      'tool:mm-crm.search',
      'tool:mm.threads.get',
    ]);
    expect(has('agent:mm.chat', 'agent:mm.summarizer', 'calls_agent')).toBe(true);
    expect(has('agent:mm.chat', 'tool:mm-crm.search', 'uses_tool')).toBe(true);
    expect(has('agent:mm.summarizer', 'input:mm.summarizer#thread', 'has_input')).toBe(true);
    expect(has('input:mm.summarizer#thread', 'tool:mm.threads.get', 'fetches')).toBe(true);
    expect(has('input:mm.summarizer#thread', 'input:mm.summarizer#threadId', 'depends_on')).toBe(true);
    expect(has('tool:mm.threads.get', 'provider:mm', 'hosted_by')).toBe(true);
    const uses = g.edges.find((e) => e.type === 'uses_tool')!;
    expect(uses).toMatchObject({ exposeAs: 'search', maxCalls: 3, surface: { kind: 'mm.messages', idPath: '$.ids[*]' } });
    expect(g.edges.find((e) => e.type === 'calls_agent')).not.toHaveProperty('surface');
  });

  it('warns about saved definitions that would fail now', () => {
    expect(g.warnings).toEqual([{ node: 'agent:mm.chat', message: 'uses provider "mm-crm" of tool "mm-crm.search" is disabled' }]);
    const disabled = buildGraph({ ...source, agents: source.agents.map((a) => (a.key === 'mm.summarizer' ? { ...a, enabled: false } : a)) });
    expect(disabled.warnings.map((w) => w.message)).toContain('calls agent "mm.summarizer", which is disabled');
  });

  it('references outside the visible namespace become external stubs', () => {
    const g2 = buildGraph({ ...source, agents: [agent('mm.x', { calls: [{ agent: 'other.agent', exposeAs: 'o', maxCalls: 1, surface: null }] })] });
    expect(g2.nodes.find((n) => n.id === 'agent:other.agent')).toEqual({ id: 'agent:other.agent', type: 'agent', key: 'other.agent', external: true });
    expect(g2.warnings[0].message).toContain('not visible');
  });

  it('focus on a tool: everything that reaches it is affected; unrelated agents are dropped', () => {
    const f = focusGraph(g, 'tool:mm.threads.get')!;
    expect(f.focus).toEqual({ node: 'tool:mm.threads.get', affectedAgents: ['mm.chat', 'mm.summarizer'] });
    const ids = f.nodes.map((n) => n.id);
    expect(ids).toContain('provider:mm'); // what it uses
    expect(ids).toContain('input:mm.summarizer#thread');
    expect(ids).not.toContain('agent:mm.lonely');
    expect(ids).not.toContain('tool:mm-crm.search'); // a sibling of an affected agent, not on a path
    expect(f.edges.every((e) => ids.includes(e.from) && ids.includes(e.to))).toBe(true);
  });

  it('focus on an agent: what it uses (down to providers) and who calls it', () => {
    const f = focusGraph(g, 'agent:mm.summarizer')!;
    expect(f.focus!.affectedAgents).toEqual(['mm.chat']);
    expect(f.nodes.map((n) => n.id)).toEqual(expect.arrayContaining(['agent:mm.chat', 'tool:mm.threads.get', 'provider:mm', 'input:mm.summarizer#threadId']));
    expect(f.warnings).toEqual(g.warnings); // the chat agent is in view, so its warning is too
    expect(focusGraph(g, 'agent:mm.chat')!.focus!.affectedAgents).toEqual([]);
    expect(focusGraph(g, 'agent:nope')).toBeUndefined();
  });
});

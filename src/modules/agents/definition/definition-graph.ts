// The definition graph for editors: agents, their inputs, the tools they fetch or may call, the
// agents they may call, and the providers hosting those tools. Built from current definitions
// (no content, no secrets). `focusGraph` keeps one node, what it uses and what depends on it.
import { inputDeps } from './args-mapping.js';
import type { DefinitionGraph, GraphEdge, GraphNode, GraphSource } from '../types/graph.types.js';

export const nodeId = {
  agent: (key: string) => `agent:${key}`,
  input: (agent: string, name: string) => `input:${agent}#${name}`,
  tool: (key: string) => `tool:${key}`,
  provider: (key: string) => `provider:${key}`,
};

export function buildGraph(src: GraphSource): DefinitionGraph {
  const nodes = new Map<string, GraphNode>();
  const edges: GraphEdge[] = [];
  const warnings: DefinitionGraph['warnings'] = [];
  const tools = new Map(src.tools.map((t) => [t.key, t]));
  const providers = new Map(src.providers.map((p) => [p.key, p]));
  const agents = new Map(src.agents.map((a) => [a.key, a]));

  for (const p of src.providers) nodes.set(nodeId.provider(p.key), { id: nodeId.provider(p.key), type: 'provider', ...p });
  for (const t of src.tools) {
    nodes.set(nodeId.tool(t.key), { id: nodeId.tool(t.key), type: 'tool', ...t });
    if (!providers.has(t.provider)) external(nodes, 'provider', t.provider);
    edges.push({ from: nodeId.tool(t.key), to: nodeId.provider(t.provider), type: 'hosted_by' });
  }

  // Why a saved reference would fail at run time now (the validator checked it when it was saved).
  const toolProblem = (key: string): string | null => {
    const t = tools.get(key);
    if (!t) return `tool "${key}" is not visible`;
    if (!t.enabled) return `tool "${key}" is disabled`;
    if (providers.get(t.provider)?.enabled === false) return `provider "${t.provider}" of tool "${key}" is disabled`;
    return null;
  };

  for (const a of src.agents) {
    const { inputs, tools: onDemand, calls, ...fields } = a;
    const id = nodeId.agent(a.key);
    nodes.set(id, { id, type: 'agent', ...fields });

    for (const i of inputs) {
      const iid = nodeId.input(a.key, i.name);
      nodes.set(iid, { id: iid, type: 'input', agent: a.key, name: i.name, source: i.source, required: i.required, trust: i.trust, exposeToModel: i.exposeToModel, systemKey: i.systemKey, description: i.description });
      edges.push({ from: id, to: iid, type: 'has_input' });
      if (i.source !== 'TOOL' || !i.tool) continue;
      if (!tools.has(i.tool)) external(nodes, 'tool', i.tool);
      edges.push({ from: iid, to: nodeId.tool(i.tool), type: 'fetches' });
      const why = toolProblem(i.tool);
      if (why) warnings.push({ node: iid, message: `fetches ${why}` });
      for (const dep of inputDeps(i.argsMapping ?? {})) edges.push({ from: iid, to: nodeId.input(a.key, dep), type: 'depends_on' });
    }
    for (const t of onDemand) {
      if (!tools.has(t.tool)) external(nodes, 'tool', t.tool);
      edges.push({ from: id, to: nodeId.tool(t.tool), type: 'uses_tool', exposeAs: t.exposeAs, maxCalls: t.maxCalls, ...(t.surface ? { surface: t.surface } : {}) });
      const why = toolProblem(t.tool);
      if (why) warnings.push({ node: id, message: `uses ${why}` });
    }
    for (const c of calls) {
      const child = agents.get(c.agent);
      if (!child) external(nodes, 'agent', c.agent);
      edges.push({ from: id, to: nodeId.agent(c.agent), type: 'calls_agent', exposeAs: c.exposeAs, maxCalls: c.maxCalls, ...(c.surface ? { surface: c.surface } : {}) });
      if (child && !child.enabled) warnings.push({ node: id, message: `calls agent "${c.agent}", which is disabled` });
      else if (!child) warnings.push({ node: id, message: `calls agent "${c.agent}", which is not visible` });
    }
  }

  return {
    nodes: [...nodes.values()].sort((x, y) => x.id.localeCompare(y.id)),
    edges: edges.sort((x, y) => x.from.localeCompare(y.from) || x.to.localeCompare(y.to) || x.type.localeCompare(y.type)),
    warnings,
  };
}

function external(nodes: Map<string, GraphNode>, type: 'agent' | 'tool' | 'provider', key: string): void {
  const id = nodeId[type](key);
  if (!nodes.has(id)) nodes.set(id, { id, type, key, external: true });
}

/**
 * The focused node, everything it uses (following edges forward) and everything that uses it
 * (following edges backward), with the edges between them. Returns undefined for an unknown node.
 */
export function focusGraph(graph: DefinitionGraph, focus: string): DefinitionGraph | undefined {
  if (!graph.nodes.some((n) => n.id === focus)) return undefined;
  const walk = (next: (id: string) => string[]): Set<string> => {
    const seen = new Set([focus]);
    const queue = [focus];
    while (queue.length) {
      for (const n of next(queue.shift()!)) {
        if (seen.has(n)) continue;
        seen.add(n);
        queue.push(n);
      }
    }
    return seen;
  };
  const uses = walk((id) => graph.edges.filter((e) => e.from === id).map((e) => e.to));
  const usedBy = walk((id) => graph.edges.filter((e) => e.to === id).map((e) => e.from));
  const keep = new Set([...uses, ...usedBy]);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const affectedAgents = [...usedBy]
    .filter((id) => id !== focus && byId.get(id)?.type === 'agent')
    .map((id) => (byId.get(id) as { key: string }).key)
    .sort();
  return {
    nodes: graph.nodes.filter((n) => keep.has(n.id)),
    edges: graph.edges.filter((e) => keep.has(e.from) && keep.has(e.to)),
    warnings: graph.warnings.filter((w) => keep.has(w.node)),
    focus: { node: focus, affectedAgents },
  };
}

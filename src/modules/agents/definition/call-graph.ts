// Save-time check of the agent call graph after `root` is saved with `calls`:
// no cycles (A → B → A would recurse forever) and no chain longer than `maxDepth` calls,
// counting both directions: agents that already call `root` (above) and what `root` calls (below).

export interface CallGraphLookup {
  /** Keys the agent calls (its current definition); [] if it calls none or doesn't exist. */
  calls(key: string): Promise<string[]>;
  /** Keys of agents whose definition calls this agent. */
  callers(key: string): Promise<string[]>;
}

export async function checkCallGraph(root: string, rootCalls: string[], g: CallGraphLookup, maxDepth: number): Promise<string[]> {
  const callsOf = (k: string) => (k === root ? Promise.resolve(rootCalls) : g.calls(k));

  // Longest chain below root, and any cycle reachable from it.
  let cycle: string[] | null = null;
  const down = async (key: string, path: string[]): Promise<string[]> => {
    let longest = [key];
    for (const next of await callsOf(key)) {
      if (path.includes(next)) {
        cycle ??= [...path, key, next].slice([...path, key].indexOf(next));
        continue;
      }
      const sub = await down(next, [...path, key]);
      if (sub.length + 1 > longest.length) longest = [key, ...sub];
      if (cycle) break;
    }
    return longest;
  };
  // Longest chain of callers above root (callers exclude root itself, so a cycle shows up below).
  const up = async (key: string, seen: string[]): Promise<string[]> => {
    let longest = [key];
    for (const caller of await g.callers(key)) {
      if (caller === root || seen.includes(caller)) continue;
      const sub = await up(caller, [...seen, key]);
      if (sub.length + 1 > longest.length) longest = [...sub, key];
    }
    return longest;
  };

  const below = await down(root, []);
  if (cycle) return [`agents: calling would loop: ${(cycle as string[]).join(' → ')}`];
  const above = await up(root, []);
  const chain = [...above.slice(0, -1), ...below];
  const depth = chain.length - 1;
  if (depth > maxDepth) return [`agents: a call chain would be ${depth} calls deep (max ${maxDepth}): ${chain.join(' → ')}`];
  return [];
}

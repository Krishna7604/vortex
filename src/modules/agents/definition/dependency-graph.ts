// Orders TOOL inputs so each runs after the inputs its args reference.
// Returns layers (inputs in one layer are independent and run in parallel),
// or the names forming a cycle.
export function toolInputLayers(
  deps: Map<string, string[]>, // tool input → inputs it references (any source)
): { layers: string[][] } | { cycle: string[] } {
  const toolInputs = new Set(deps.keys());
  const remaining = new Map([...deps].map(([k, v]) => [k, new Set(v.filter((d) => toolInputs.has(d)))]));
  const layers: string[][] = [];
  while (remaining.size > 0) {
    const ready = [...remaining].filter(([, d]) => d.size === 0).map(([k]) => k).sort();
    if (ready.length === 0) return { cycle: [...remaining.keys()].sort() };
    layers.push(ready);
    for (const k of ready) remaining.delete(k);
    for (const d of remaining.values()) for (const k of ready) d.delete(k);
  }
  return { layers };
}

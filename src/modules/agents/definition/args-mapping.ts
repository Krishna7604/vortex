// Tool-input args: a JSON object whose top-level values are literals or
// references { "$from": "input.<name>" | "system.<key>" }, replaced with the
// referenced value as-is (typed: an integer stays an integer). No interpolation.

export interface Ref {
  scope: 'input' | 'system';
  name: string;
}

export function isRefObject(v: unknown): v is { $from: string } {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length === 1 && typeof (v as { $from?: unknown }).$from === 'string';
}

export function parseRef(s: string): Ref | null {
  const m = /^(input|system)\.([A-Za-z][A-Za-z0-9_]*)$/.exec(s);
  return m ? { scope: m[1] as Ref['scope'], name: m[2] } : null;
}

/** True if a "$from" appears anywhere below the top level (not supported). */
export function hasNestedRef(v: unknown): boolean {
  if (Array.isArray(v)) return v.some((x) => isRefObject(x) || hasNestedRef(x));
  if (v && typeof v === 'object') return Object.values(v).some((x) => isRefObject(x) || hasNestedRef(x));
  return false;
}

/** Input names a mapping depends on. */
export function inputDeps(mapping: Record<string, unknown>): string[] {
  const deps: string[] = [];
  for (const v of Object.values(mapping)) {
    if (!isRefObject(v)) continue;
    const ref = parseRef(v.$from);
    if (ref?.scope === 'input') deps.push(ref.name);
  }
  return deps;
}

/** Builds args; `nullDeps` lists referenced values that are null/undefined. */
export function applyMapping(
  mapping: Record<string, unknown>,
  inputs: Record<string, unknown>,
  system: Record<string, unknown>,
): { args: Record<string, unknown>; nullDeps: string[] } {
  const args: Record<string, unknown> = {};
  const nullDeps: string[] = [];
  for (const [k, v] of Object.entries(mapping)) {
    if (!isRefObject(v)) {
      args[k] = v;
      continue;
    }
    const ref = parseRef(v.$from)!;
    const value = ref.scope === 'input' ? inputs[ref.name] : system[ref.name];
    if (value === null || value === undefined) nullDeps.push(v.$from);
    else args[k] = value;
  }
  return { args, nullDeps };
}

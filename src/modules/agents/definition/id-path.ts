// Artifacts (plans/stream-agents.md § Artifacts): `surface.idPath` says where the ids are in a
// tool's result / called agent's output, e.g. "$.messages[*].threadId". A small JSONPath subset:
// `$`, then `.field` and `[*]` steps. Checked against the result schema at save time; evaluated on
// the validated value at run time. Pure: no I/O.

export type IdPathStep = { field: string } | { each: true };

const STEP = /^(?:\.([A-Za-z_][A-Za-z0-9_]*)|\[\*\])/;
const MAX_PATH_CHARS = 200;
/** Most ids one artifact records (the client re-fetches by id; more than a page of cards is noise). */
export const MAX_ARTIFACT_IDS = 100;

/** The steps of `path`, or null if it isn't `$` followed by `.field` / `[*]` steps. */
export function parseIdPath(path: string): IdPathStep[] | null {
  if (path.length > MAX_PATH_CHARS || !path.startsWith('$')) return null;
  const steps: IdPathStep[] = [];
  let rest = path.slice(1);
  while (rest.length) {
    const m = STEP.exec(rest);
    if (!m) return null;
    steps.push(m[1] !== undefined ? { field: m[1] } : { each: true });
    rest = rest.slice(m[0].length);
  }
  return steps;
}

const types = (schema: Record<string, unknown>): string[] => {
  const t = schema.type;
  return Array.isArray(t) ? (t as string[]) : typeof t === 'string' ? [t] : [];
};

/**
 * Why `steps` can't be followed in `schema` (null = it ends at string/number/integer ids).
 * Only plain `properties` / `items` are followed: a path through `$ref`, `anyOf`… is reported.
 */
export function checkIdPath(steps: IdPathStep[], schema: Record<string, unknown>): string | null {
  let at: Record<string, unknown> = schema;
  let where = '$';
  for (const step of steps) {
    if ('field' in step) {
      const props = at.properties as Record<string, Record<string, unknown>> | undefined;
      const next = props?.[step.field];
      if (!next || typeof next !== 'object') return `${where} has no property "${step.field}" in the schema`;
      at = next;
      where += `.${step.field}`;
    } else {
      if (!types(at).includes('array') || !at.items || typeof at.items !== 'object' || Array.isArray(at.items)) return `${where} is not an array with "items" in the schema`;
      at = at.items as Record<string, unknown>;
      where += '[*]';
    }
  }
  const leaf = types(at);
  if (!leaf.length || !leaf.every((t) => t === 'string' || t === 'number' || t === 'integer' || t === 'null')) {
    return `${where} must be a string or number in the schema (an id)`;
  }
  return null;
}

/** The ids at `steps` in `value`: strings/numbers only, de-duplicated, in order, at most MAX_ARTIFACT_IDS. */
export function collectIds(value: unknown, steps: IdPathStep[]): (string | number)[] {
  let current: unknown[] = [value];
  for (const step of steps) {
    const next: unknown[] = [];
    for (const v of current) {
      if ('field' in step) {
        if (v && typeof v === 'object' && !Array.isArray(v) && step.field in v) next.push((v as Record<string, unknown>)[step.field]);
      } else if (Array.isArray(v)) next.push(...v);
    }
    current = next;
  }
  const seen = new Set<string | number>();
  for (const v of current) {
    if ((typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))) && !seen.has(v)) seen.add(v);
    if (seen.size >= MAX_ARTIFACT_IDS) break;
  }
  return [...seen];
}

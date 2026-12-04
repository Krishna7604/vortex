// Logic-less instruction templates: only {{input.<name>}} placeholders, replaced
// with plain values. Never evaluated as code.
const PLACEHOLDER = /\{\{\s*([^{}]*?)\s*\}\}/g;

/** Inner expressions of every placeholder, e.g. ['input.labels']. */
export function placeholders(template: string): string[] {
  return [...template.matchAll(PLACEHOLDER)].map((m) => m[1]);
}

/** Replaces {{input.x}}: strings as-is, everything else as JSON. */
export function renderTemplate(template: string, inputs: Record<string, unknown>): string {
  return template.replace(PLACEHOLDER, (_, expr: string) => {
    const name = expr.startsWith('input.') ? expr.slice('input.'.length) : '';
    const v = inputs[name];
    return typeof v === 'string' ? v : JSON.stringify(v ?? null);
  });
}

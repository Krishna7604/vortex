// What a calling model sees for an agent it may call: the child's description (its capability
// contract) plus a generated "Takes / Returns" line, and a JSON Schema of the arguments it must
// pass (the child's USER inputs). Pure functions: used at save time, at run time and in reads.

type Schema = Record<string, unknown>;

export interface CallableInput {
  name: string;
  source: string;
  schema: Schema;
  required: boolean;
  description: string | null;
}

export interface CallableAgent {
  description: string;
  inputs: CallableInput[];
  outputMode: 'JSON' | 'TEXT';
  outputSchema: Schema | null;
}

/** Only USER inputs are supplied by a caller; everything else the child resolves itself. */
const callerInputs = (inputs: CallableInput[]) => inputs.filter((i) => i.source === 'USER');

/** JSON Schema of the call's arguments: one property per USER input of the child. */
export function agentCallParameters(agent: Pick<CallableAgent, 'inputs'>): Schema {
  const inputs = callerInputs(agent.inputs);
  return {
    type: 'object',
    properties: Object.fromEntries(inputs.map((i) => [i.name, i.description ? { ...i.schema, description: i.description } : i.schema])),
    required: inputs.filter((i) => i.required).map((i) => i.name),
    additionalProperties: false,
  };
}

/** e.g. 'Takes: threadId: integer, tone?: one of "formal" | "casual". Returns: text.' */
export function capabilityLine(agent: CallableAgent): string {
  const inputs = callerInputs(agent.inputs);
  const takes = inputs.length ? inputs.map((i) => `${i.name}${i.required ? '' : '?'}: ${describeShape(i.schema)}`).join(', ') : 'nothing';
  const returns = agent.outputMode === 'TEXT' || !agent.outputSchema ? 'text' : `JSON ${describeShape(agent.outputSchema)}`;
  return `Takes: ${takes}. Returns: ${returns}.`;
}

/** The description the calling model reads: the contract (or the mapping's override) + the shape line. */
export function agentCallDescription(agent: CallableAgent, override: string | null = null): string {
  return `${override ?? agent.description}\n${capabilityLine(agent)}`;
}

/** Compact, human/model-readable rendering of a JSON Schema (not a full JSON Schema printer). */
export function describeShape(schema: Schema, depth = 0): string {
  if (Array.isArray(schema.enum)) {
    const vals = schema.enum.slice(0, 6).map((v) => JSON.stringify(v));
    return `one of ${vals.join(' | ')}${schema.enum.length > 6 ? ' | …' : ''}`;
  }
  if ('const' in schema) return JSON.stringify(schema.const);
  for (const k of ['anyOf', 'oneOf'] as const) {
    if (Array.isArray(schema[k])) return (schema[k] as Schema[]).map((s) => describeShape(s, depth)).join(' | ');
  }
  const type = schema.type;
  if (Array.isArray(type)) return type.map((t) => describeShape({ ...schema, type: t }, depth)).join(' | ');
  switch (type) {
    case 'array': {
      const items = schema.items && typeof schema.items === 'object' ? describeShape(schema.items as Schema, depth + 1) : 'any';
      const max = typeof schema.maxItems === 'number' ? ` (max ${schema.maxItems})` : '';
      return `${/[ |]/.test(items) && !items.startsWith('{') ? `(${items})` : items}[]${max}`;
    }
    case 'object': {
      const props = (schema.properties ?? {}) as Record<string, Schema>;
      const names = Object.keys(props);
      if (names.length === 0 || depth >= 2) return 'object';
      const required = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
      return `{ ${names.map((n) => `${n}${required.has(n) ? '' : '?'}: ${describeShape(props[n], depth + 1)}`).join(', ')} }`;
    }
    case 'string':
      return typeof schema.format === 'string' ? `string (${schema.format})` : 'string';
    case 'integer':
    case 'number':
    case 'boolean':
    case 'null':
      return type;
    default:
      return 'any';
  }
}

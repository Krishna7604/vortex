import { Ajv2020 } from 'ajv/dist/2020.js';
import { agentBody } from '../dto/agent.dto.js';
import { agentDefinitionJsonSchema, definitionFacts, DEFINITION_RULES } from '../definition/definition-schema.js';

const schema = agentDefinitionJsonSchema() as { properties: Record<string, { description?: string }>; required: string[] };
// Editors may add their own keywords (`pattern` hints are standard; meta adds nothing else).
const validate = new Ajv2020({ strict: false }).compile(schema);

const draft = {
  description: 'Labels one mail thread with a category.',
  instructions: 'Pick one label.',
  outputMode: 'JSON',
  outputSchema: { type: 'object' },
  fallbackOutput: {},
  inputs: [{ name: 'threadId', source: 'USER', schema: { type: 'integer' } }],
  tools: [{ tool: 'mailmole.messages.search', exposeAs: 'search_mail', surface: { kind: 'mailmole.messages', idPath: '$.messages[*].threadId' } }],
};

describe('agent definition JSON Schema', () => {
  it('is generated from the request schema: same fields, same required ones', () => {
    expect(Object.keys(schema.properties).sort()).toEqual(Object.keys(agentBody.shape).sort());
    expect(schema.required.sort()).toEqual(['description', 'fallbackOutput', 'instructions', 'outputMode']);
  });

  it('accepts what the API accepts and rejects what it rejects (shape)', () => {
    expect(agentBody.safeParse(draft).success).toBe(true);
    expect(validate(draft)).toBe(true);
    for (const bad of [{ ...draft, colour: 'red' }, { ...draft, kind: 'LOOP' }, { ...draft, description: 'short' }, { ...draft, limits: { maxSteps: 99 } }]) {
      expect(agentBody.safeParse(bad).success).toBe(false);
      expect(validate(bad)).toBe(false);
    }
  });

  it('documents every top-level field an editor shows, and carries pattern hints', () => {
    for (const f of ['description', 'instructions', 'kind', 'memory', 'outputMode', 'delivery', 'outputSchema', 'fallbackOutput']) {
      expect(schema.properties[f].description, f).toBeTruthy();
    }
    const tools = schema.properties.tools as unknown as { items: { properties: { exposeAs: { pattern: string } } } };
    expect(tools.items.properties.exposeAs.pattern).toBe(definitionFacts().patterns.exposeAs);
  });

  it('pattern hints match what the validator enforces, and rules are listed', () => {
    const facts = definitionFacts();
    expect(new RegExp(facts.key.pattern).test('mailmole.thread-labeler')).toBe(true);
    expect(new RegExp(facts.patterns.inputName).test('Thread')).toBe(false);
    expect(facts.systemKeys).toEqual(['now', 'timezone']);
    expect(DEFINITION_RULES.length).toBeGreaterThan(10);
  });
});

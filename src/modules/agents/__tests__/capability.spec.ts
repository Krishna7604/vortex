import { agentCallDescription, agentCallParameters, capabilityLine, describeShape } from '../definition/capability.js';

const summarizer = {
  description: 'Summarize one email thread in 3-6 bullet lines.',
  inputs: [
    { name: 'threadId', source: 'USER', schema: { type: 'integer' }, required: true, description: 'The thread to summarize' },
    { name: 'tone', source: 'USER', schema: { enum: ['brief', 'detailed'] }, required: false, description: null },
    { name: 'thread', source: 'TOOL', schema: { type: 'object' }, required: true, description: null },
    { name: 'today', source: 'SYSTEM', schema: { type: 'string' }, required: true, description: null },
  ],
  outputMode: 'TEXT' as const,
  outputSchema: null,
};

describe('agent capability (what a calling model sees)', () => {
  it('Takes = USER inputs only (others the child resolves itself); Returns from the output contract', () => {
    expect(capabilityLine(summarizer)).toBe('Takes: threadId: integer, tone?: one of "brief" | "detailed". Returns: text.');
    const labeler = {
      ...summarizer,
      inputs: [],
      outputMode: 'JSON' as const,
      outputSchema: {
        type: 'object',
        required: ['labels'],
        properties: { labels: { type: 'array', maxItems: 3, items: { enum: ['Work', 'Bills'] } }, chips: { type: 'array', items: { type: 'string' } } },
      },
    };
    expect(capabilityLine(labeler)).toBe('Takes: nothing. Returns: JSON { labels: (one of "Work" | "Bills")[] (max 3), chips?: string[] }.');
  });

  it('description = contract (or override) + the generated line', () => {
    expect(agentCallDescription(summarizer)).toBe(
      'Summarize one email thread in 3-6 bullet lines.\nTakes: threadId: integer, tone?: one of "brief" | "detailed". Returns: text.',
    );
    expect(agentCallDescription(summarizer, 'Use for long threads.')).toMatch(/^Use for long threads\.\nTakes: /);
  });

  it('parameters: one property per USER input, required ones required, nothing else accepted', () => {
    expect(agentCallParameters(summarizer)).toEqual({
      type: 'object',
      properties: { threadId: { type: 'integer', description: 'The thread to summarize' }, tone: { enum: ['brief', 'detailed'] } },
      required: ['threadId'],
      additionalProperties: false,
    });
  });

  it('describeShape: unions, formats, nesting depth', () => {
    expect(describeShape({ type: ['string', 'null'] })).toBe('string | null');
    expect(describeShape({ type: 'string', format: 'date-time' })).toBe('string (date-time)');
    expect(describeShape({ type: 'object', properties: { a: { type: 'object', properties: { b: { type: 'object', properties: { c: { type: 'string' } } } } } } })).toBe(
      '{ a?: { b?: object } }',
    );
  });
});

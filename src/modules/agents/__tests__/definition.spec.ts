import { placeholders, renderTemplate } from '../definition/template.js';
import { applyMapping, hasNestedRef, inputDeps, isRefObject, parseRef } from '../definition/args-mapping.js';
import { toolInputLayers } from '../definition/dependency-graph.js';

describe('template', () => {
  it('finds placeholders and renders values (strings raw, others JSON), never evaluating', () => {
    const t = 'Pick from {{ input.labels }} for {{input.lang}}; {{constructor.constructor}}';
    expect(placeholders(t)).toEqual(['input.labels', 'input.lang', 'constructor.constructor']);
    expect(renderTemplate(t, { labels: ['A', 'B'], lang: 'te' })).toBe('Pick from ["A","B"] for te; null');
  });
});

describe('args mapping', () => {
  it('recognizes references', () => {
    expect(isRefObject({ $from: 'input.x' })).toBe(true);
    expect(isRefObject({ $from: 'input.x', other: 1 })).toBe(false);
    expect(parseRef('input.threadId')).toEqual({ scope: 'input', name: 'threadId' });
    expect(parseRef('system.now')).toEqual({ scope: 'system', name: 'now' });
    expect(parseRef('env.SECRET')).toBeNull();
    expect(hasNestedRef({ a: [{ $from: 'input.x' }] })).toBe(true);
  });

  it('applies typed values and reports null dependencies', () => {
    const mapping = { threadId: { $from: 'input.threadId' }, at: { $from: 'system.now' }, maxMessages: 5, q: { $from: 'input.q' } };
    expect(inputDeps(mapping)).toEqual(['threadId', 'q']);
    const out = applyMapping(mapping, { threadId: 881, q: null }, { now: 'T' });
    expect(out.args).toEqual({ threadId: 881, at: 'T', maxMessages: 5 });
    expect(typeof out.args.threadId).toBe('number');
    expect(out.nullDeps).toEqual(['input.q']);
  });
});

describe('dependency layers', () => {
  it('orders tool inputs, parallel where independent', () => {
    const deps = new Map([['b', ['a', 'userInput']], ['a', []], ['c', []], ['d', ['b', 'c']]]);
    expect(toolInputLayers(deps)).toEqual({ layers: [['a', 'c'], ['b'], ['d']] });
  });

  it('detects cycles', () => {
    expect(toolInputLayers(new Map([['a', ['b']], ['b', ['a']], ['c', []]]))).toEqual({ cycle: ['a', 'b'] });
  });
});

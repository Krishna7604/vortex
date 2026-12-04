import { checkIdPath, collectIds, MAX_ARTIFACT_IDS, parseIdPath } from '../definition/id-path.js';

describe('idPath', () => {
  it('parses $ with .field and [*] steps; rejects anything else', () => {
    expect(parseIdPath('$')).toEqual([]);
    expect(parseIdPath('$.messages[*].threadId')).toEqual([{ field: 'messages' }, { each: true }, { field: 'threadId' }]);
    expect(parseIdPath('$[*]')).toEqual([{ each: true }]);
    for (const bad of ['messages', '$.', '$..a', '$[0]', "$['a']", '$.a b', '$.1a', `$${'.a'.repeat(101)}`]) expect(parseIdPath(bad)).toBeNull();
  });

  it('follows properties/items in the schema and needs an id-like leaf', () => {
    const schema = { type: 'object', properties: { list: { type: 'array', items: { type: 'object', properties: { id: { type: ['string', 'null'] }, n: { type: 'integer' } } } } } };
    expect(checkIdPath(parseIdPath('$.list[*].id')!, schema)).toBeNull();
    expect(checkIdPath(parseIdPath('$.list[*].n')!, schema)).toBeNull();
    expect(checkIdPath(parseIdPath('$.list')!, schema)).toBe('$.list must be a string or number in the schema (an id)');
    expect(checkIdPath(parseIdPath('$.list.id')!, schema)).toBe('$.list has no property "id" in the schema');
    expect(checkIdPath(parseIdPath('$[*]')!, schema)).toBe('$ is not an array with "items" in the schema');
    expect(checkIdPath(parseIdPath('$.x')!, { anyOf: [] })).toBe('$ has no property "x" in the schema');
  });

  it('collects string/number ids in order, de-duplicated, skipping other values, capped', () => {
    const steps = parseIdPath('$.list[*].id')!;
    expect(collectIds({ list: [{ id: 3 }, { id: 'a' }, { id: 3 }, { id: null }, { id: { x: 1 } }, {}, 'junk'] }, steps)).toEqual([3, 'a']);
    expect(collectIds({ list: 'not an array' }, steps)).toEqual([]);
    expect(collectIds(null, steps)).toEqual([]);
    expect(collectIds('t-1', [])).toEqual(['t-1']);
    const many = { list: Array.from({ length: 150 }, (_, i) => ({ id: i })) };
    expect(collectIds(many, steps)).toHaveLength(MAX_ARTIFACT_IDS);
  });
});

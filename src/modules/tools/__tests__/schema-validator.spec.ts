import { SchemaValidatorService } from '../services/schema-validator.service.js';

describe('SchemaValidatorService', () => {
  const v = new SchemaValidatorService();
  const schema = {
    type: 'object',
    properties: { threadId: { type: 'integer', minimum: 1 }, at: { type: 'string', format: 'date-time' } },
    required: ['threadId'],
    additionalProperties: false,
  };

  describe('checkSchema', () => {
    it('accepts a valid schema', () => expect(v.checkSchema(schema)).toEqual([]));
    it('rejects non-objects', () => {
      expect(v.checkSchema([])).toEqual(['must be a JSON object']);
      expect(v.checkSchema('x')).toEqual(['must be a JSON object']);
    });
    it('rejects unknown keywords (typos)', () => {
      expect(v.checkSchema({ type: 'object', requried: ['a'] })[0]).toMatch(/requried/);
    });
    it('rejects $id', () => expect(v.checkSchema({ $id: 'x', type: 'object' })).toEqual(['"$id" is not supported']));
    it('can check the same schema object twice (no Ajv cache collision)', () => {
      expect(v.checkSchema(schema)).toEqual([]);
      expect(v.checkSchema(schema)).toEqual([]);
    });
  });

  describe('validate', () => {
    it('accepts valid data, including formats', () => {
      expect(v.validate('t:1', 'a', schema, { threadId: 5, at: '2026-11-20T10:00:00Z' })).toEqual({ ok: true });
    });
    it('reports every error with its path', () => {
      const out = v.validate('t:1', 'a', schema, { threadId: 0, at: 'yesterday', extra: 1 });
      expect(out.ok).toBe(false);
      expect(!out.ok && out.errors).toEqual(
        expect.arrayContaining([
          '/threadId must be >= 1',
          '/at must match format "date-time"',
          '/ must NOT have additional properties',
        ]),
      );
    });
    it('recompiles when the version changes', () => {
      expect(v.validate('t:2', 'v1', { type: 'object', required: ['a'] }, {}).ok).toBe(false);
      expect(v.validate('t:2', 'v2', { type: 'object' }, {}).ok).toBe(true);
    });
  });
});

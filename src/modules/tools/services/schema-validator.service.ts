import { Injectable } from '@nestjs/common';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { AnySchema, ErrorObject, ValidateFunction } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { MAX_REPORTED_ERRORS, MAX_SCHEMA_BYTES } from '../constants/tools.constants.js';
import type { ValidationOutcome } from '../types/schema-validator.types.js';

// ajv-formats is CommonJS; under nodenext the callable is on `.default`.
const addFormats = addFormatsModule.default ?? addFormatsModule;

// JSON Schema (draft 2020-12) validation for tool args/results (and, from
// Phase 2, agent inputs/outputs). Schemas come from the admin API and are
// compiled once per (cacheKey, version).
@Injectable()
export class SchemaValidatorService {
  private readonly ajv = new Ajv2020({
    allErrors: true,
    // Unknown keywords are errors: catches typos like "requried" at save time.
    strictSchema: true,
    strictNumbers: true,
    // Don't demand `type` next to every applicator keyword: too noisy for hand-written schemas.
    strictTypes: false,
    strictTuples: false,
    strictRequired: false,
  });

  private readonly compiled = new Map<string, { version: string; schema: object; fn: ValidateFunction }>();

  constructor() {
    addFormats(this.ajv);
  }

  /** Problems with a schema definition; [] when it's usable. Never caches. */
  checkSchema(schema: unknown): string[] {
    if (typeof schema !== 'object' || schema === null || Array.isArray(schema)) {
      return ['must be a JSON object'];
    }
    const json = JSON.stringify(schema);
    if (Buffer.byteLength(json) > MAX_SCHEMA_BYTES) return [`must be at most ${MAX_SCHEMA_BYTES} bytes`];
    // $id registers schemas globally in Ajv; two tools sharing an $id would collide.
    if (json.includes('"$id"')) return ['"$id" is not supported'];
    try {
      this.ajv.compile(schema as AnySchema);
      return [];
    } catch (e) {
      return [e instanceof Error ? e.message : String(e)];
    } finally {
      this.ajv.removeSchema(schema as AnySchema);
    }
  }

  /** One-off validation (definition checks at save time). Assumes checkSchema passed; never caches. */
  validateOnce(schema: object, data: unknown): ValidationOutcome {
    try {
      const fn = this.ajv.compile(schema as AnySchema);
      return fn(data) ? { ok: true } : { ok: false, errors: formatErrors(fn.errors ?? []) };
    } catch (e) {
      return { ok: false, errors: [e instanceof Error ? e.message : String(e)] };
    } finally {
      this.ajv.removeSchema(schema as AnySchema);
    }
  }

  /**
   * Validate `data` against `schema`. `cacheKey` identifies the schema slot
   * (e.g. `args:12`) and `version` its revision (e.g. the row's updatedAt);
   * a new version recompiles and evicts the old one.
   */
  validate(cacheKey: string, version: string, schema: object, data: unknown): ValidationOutcome {
    let entry = this.compiled.get(cacheKey);
    if (!entry || entry.version !== version) {
      if (entry) this.ajv.removeSchema(entry.schema as AnySchema);
      entry = { version, schema, fn: this.ajv.compile(schema as AnySchema) };
      this.compiled.set(cacheKey, entry);
    }
    if (entry.fn(data)) return { ok: true };
    return { ok: false, errors: formatErrors(entry.fn.errors ?? []) };
  }
}

function formatErrors(errors: ErrorObject[]): string[] {
  return errors.slice(0, MAX_REPORTED_ERRORS).map((e) => `${e.instancePath || '/'} ${e.message ?? 'is invalid'}`);
}

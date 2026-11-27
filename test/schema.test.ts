import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { canonicalJson } from '../src/canonical.js';
import { checkClaim } from '../src/check.js';
import {
  CheckReportSchema,
  ClaimSpecV1Schema,
  EvaluationContextSchema,
  EvidenceSetSchema,
  ResolutionResultSchema,
} from '../src/model.js';
import { resolve } from '../src/resolver.js';
import { PUBLIC_SCHEMAS, buildPublicJsonSchema } from '../src/schemas.js';

type JsonSchema = Record<string, unknown>;

/** Minimal standalone Draft 2020-12 validator covering all keywords emitted in schemas/v1. */
function validateAgainstJsonSchema(
  value: unknown,
  schema: JsonSchema,
  path = '$',
): string[] {
  const errors: string[] = [];
  if (Object.keys(schema).length === 0) return errors;

  if (Object.hasOwn(schema, 'const') && value !== schema.const) {
    errors.push(`${path}: expected const ${JSON.stringify(schema.const)}`);
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push(`${path}: expected enum ${JSON.stringify(schema.enum)}`);
  }
  if (schema.not && typeof schema.not === 'object') {
    const notErrors = validateAgainstJsonSchema(
      value,
      schema.not as JsonSchema,
      path,
    );
    if (notErrors.length === 0) {
      errors.push(`${path}: matched forbidden 'not' subschema`);
    }
  }
  if (Array.isArray(schema.anyOf)) {
    const matched = schema.anyOf.some(
      (sub) =>
        validateAgainstJsonSchema(value, sub as JsonSchema, path).length === 0,
    );
    if (!matched) errors.push(`${path}: matched none of anyOf`);
  }

  const expectedType = schema.type;
  if (expectedType === 'string') {
    if (typeof value !== 'string') {
      errors.push(`${path}: expected string`);
      return errors;
    }
    if (typeof schema.minLength === 'number' && value.length < schema.minLength)
      errors.push(`${path}: string shorter than ${schema.minLength}`);
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength)
      errors.push(`${path}: string longer than ${schema.maxLength}`);
    if (
      typeof schema.pattern === 'string' &&
      !new RegExp(schema.pattern, 'u').test(value)
    )
      errors.push(`${path}: string failed pattern ${schema.pattern}`);
  } else if (expectedType === 'integer') {
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      errors.push(`${path}: expected integer`);
      return errors;
    }
    if (typeof schema.minimum === 'number' && value < schema.minimum)
      errors.push(`${path}: < ${schema.minimum}`);
    if (typeof schema.maximum === 'number' && value > schema.maximum)
      errors.push(`${path}: > ${schema.maximum}`);
  } else if (expectedType === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      errors.push(`${path}: expected finite number`);
    }
  } else if (expectedType === 'boolean') {
    if (typeof value !== 'boolean') errors.push(`${path}: expected boolean`);
  } else if (expectedType === 'array') {
    if (!Array.isArray(value)) {
      errors.push(`${path}: expected array`);
      return errors;
    }
    if (typeof schema.minItems === 'number' && value.length < schema.minItems)
      errors.push(`${path}: fewer than ${schema.minItems} items`);
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems)
      errors.push(`${path}: more than ${schema.maxItems} items`);
    if (schema.items && typeof schema.items === 'object') {
      for (let i = 0; i < value.length; i++) {
        errors.push(
          ...validateAgainstJsonSchema(
            value[i],
            schema.items as JsonSchema,
            `${path}[${i}]`,
          ),
        );
      }
    }
  } else if (expectedType === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      errors.push(`${path}: expected object`);
      return errors;
    }
    const obj = value as Record<string, unknown>;
    const props = (schema.properties ?? {}) as Record<string, JsonSchema>;
    if (Array.isArray(schema.required)) {
      for (const req of schema.required as string[]) {
        if (!Object.hasOwn(obj, req) || obj[req] === undefined) {
          errors.push(`${path}.${req}: required property missing`);
        }
      }
    }
    if (schema.propertyNames && typeof schema.propertyNames === 'object') {
      for (const key of Object.keys(obj)) {
        errors.push(
          ...validateAgainstJsonSchema(
            key,
            schema.propertyNames as JsonSchema,
            `${path}<key:${key}>`,
          ),
        );
      }
    }
    for (const [key, val] of Object.entries(obj)) {
      if (val === undefined) continue;
      if (Object.hasOwn(props, key)) {
        errors.push(
          ...validateAgainstJsonSchema(val, props[key]!, `${path}.${key}`),
        );
      } else if (schema.additionalProperties === false) {
        errors.push(`${path}.${key}: unexpected additional property`);
      } else if (
        schema.additionalProperties &&
        typeof schema.additionalProperties === 'object'
      ) {
        errors.push(
          ...validateAgainstJsonSchema(
            val,
            schema.additionalProperties as JsonSchema,
            `${path}.${key}`,
          ),
        );
      }
    }
  }
  return errors;
}

const SCHEMAS_DIR = new URL('../schemas/v1/', import.meta.url);

function loadSchema(filename: string): JsonSchema {
  return JSON.parse(
    readFileSync(new URL(filename, SCHEMAS_DIR), 'utf8'),
  ) as JsonSchema;
}

function readJsonRelative(rel: string): unknown {
  return JSON.parse(
    readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8'),
  ) as unknown;
}

test('generated schemas/v1 artifacts are fresh, complete, and deterministic', () => {
  const actualFiles = readdirSync(SCHEMAS_DIR).sort();
  const expectedFiles = PUBLIC_SCHEMAS.map((entry) => entry.filename).sort();
  assert.deepEqual(actualFiles, expectedFiles);

  for (const entry of PUBLIC_SCHEMAS) {
    const onDisk = readFileSync(new URL(entry.filename, SCHEMAS_DIR), 'utf8');
    const parsed = JSON.parse(onDisk) as JsonSchema;
    const generated = buildPublicJsonSchema(entry);
    assert.equal(
      canonicalJson(parsed),
      canonicalJson(generated),
      `${entry.filename} is stale`,
    );
    assert.equal(
      parsed.$schema,
      'https://json-schema.org/draft/2020-12/schema',
    );
    assert.equal(
      parsed.$id,
      `https://claimlint.dev/schemas/v1/${entry.filename}`,
    );
    assert.equal(parsed.title, entry.title);
    assert.equal(parsed.type, 'object');
  }
});

test('representative positive fixtures validate against exported JSON schemas', () => {
  const claimSchema = loadSchema('claim-spec.schema.json');
  const evidenceSchema = loadSchema('evidence-set.schema.json');
  const observationSchema = loadSchema('evidence-observation.schema.json');
  const contextSchema = loadSchema('evaluation-context.schema.json');
  const resultSchema = loadSchema('resolution-result.schema.json');
  const reportSchema = loadSchema('check-report.schema.json');

  const broken = readJsonRelative('examples/broken-demo.json');
  const hardened = readJsonRelative('examples/hardened-demo.json');
  const exactEvidence = readJsonRelative(
    'examples/evidence/exact-strike.json',
  ) as {
    observations: unknown[];
  };
  const context = { asOf: '2027-02-05T12:00:00Z' };

  assert.deepEqual(validateAgainstJsonSchema(broken, claimSchema), []);
  assert.deepEqual(validateAgainstJsonSchema(hardened, claimSchema), []);
  assert.deepEqual(
    validateAgainstJsonSchema(exactEvidence, evidenceSchema),
    [],
  );
  assert.deepEqual(
    validateAgainstJsonSchema(exactEvidence.observations[0], observationSchema),
    [],
  );
  assert.deepEqual(validateAgainstJsonSchema(context, contextSchema), []);

  const resolved = resolve(hardened, exactEvidence, context);
  assert.equal(ResolutionResultSchema.safeParse(resolved).success, true);
  assert.deepEqual(validateAgainstJsonSchema(resolved, resultSchema), []);

  const invalidResolved = resolve({}, exactEvidence, context);
  assert.equal(ResolutionResultSchema.safeParse(invalidResolved).success, true);
  assert.deepEqual(
    validateAgainstJsonSchema(invalidResolved, resultSchema),
    [],
  );

  for (const spec of [broken, hardened, {}]) {
    const report = checkClaim(spec, { runs: 2, seed: 18472941 });
    assert.equal(CheckReportSchema.safeParse(report).success, true);
    assert.deepEqual(validateAgainstJsonSchema(report, reportSchema), []);
  }
});

test('malformed fixtures fail both exported JSON schemas and runtime schemas', () => {
  const claimSchema = loadSchema('claim-spec.schema.json');
  const evidenceSchema = loadSchema('evidence-set.schema.json');
  const contextSchema = loadSchema('evaluation-context.schema.json');
  const resultSchema = loadSchema('resolution-result.schema.json');

  const hardened = readJsonRelative('examples/hardened-demo.json') as Record<
    string,
    unknown
  >;

  const badClaims: unknown[] = [
    {},
    { ...hardened, unknownField: true },
    { ...hardened, schemaVersion: '2.0' },
    { ...hardened, condition: { comparator: '~=', strike: '31' } },
    { ...hardened, condition: { comparator: '>', strike: '31.0' } },
    { ...hardened, condition: { comparator: '>', strike: '-0' } },
    { ...hardened, condition: { comparator: '>', strike: 31 } },
    {
      ...hardened,
      sources: [{ id: '-bad', name: 'Bad', priority: 1 }],
    },
    {
      ...hardened,
      sources: [{ id: 'ok', name: 'Bad priority', priority: 0 }],
    },
  ];
  for (const bad of badClaims) {
    assert.ok(validateAgainstJsonSchema(bad, claimSchema).length > 0);
    assert.equal(ClaimSpecV1Schema.safeParse(bad).success, false);
  }

  const badEvidence: unknown[] = [
    {},
    { observations: [], events: [], extra: 1 },
    { observations: [{}] },
    {
      observations: [
        {
          id: 'o1',
          sourceId: 'issuer',
          entityId: 'northstar',
          metricId: 'cloud-net-sales',
          definitionId: 'cloud-net-sales-v1',
          value: '1e3',
          unit: 'USD',
          reportingPeriod: (hardened.reference as Record<string, unknown>)
            .reportingPeriod,
          publishedAt: '2027-01-20T00:00:00Z',
          availableAt: '2027-01-20T00:00:00Z',
          status: 'final',
        },
      ],
    },
  ];
  for (const bad of badEvidence) {
    assert.ok(validateAgainstJsonSchema(bad, evidenceSchema).length > 0);
    assert.equal(EvidenceSetSchema.safeParse(bad).success, false);
  }

  const badContexts: unknown[] = [
    {},
    { asOf: '2027-02-05T12:00:00' },
    { asOf: '2027-02-05T12:00:00Z', extra: 'x' },
  ];
  for (const bad of badContexts) {
    assert.ok(validateAgainstJsonSchema(bad, contextSchema).length > 0);
    assert.equal(EvaluationContextSchema.safeParse(bad).success, false);
  }

  const badResult = {
    engineVersion: '0.1.1',
    status: 'UNKNOWN',
    terminal: false,
    reasonCodes: [],
    evidenceUsed: [],
    trace: [],
  };
  assert.ok(validateAgainstJsonSchema(badResult, resultSchema).length > 0);
  assert.equal(ResolutionResultSchema.safeParse(badResult).success, false);
});

test('all valid conformance corpus inputs pass exported JSON schemas', () => {
  const claimSchema = loadSchema('claim-spec.schema.json');
  const evidenceSchema = loadSchema('evidence-set.schema.json');
  const contextSchema = loadSchema('evaluation-context.schema.json');

  const manifest = readJsonRelative('conformance/v1/manifest.json') as {
    cases: { id: string; path: string }[];
  };
  for (const entry of manifest.cases) {
    const base = join('conformance/v1', entry.path);
    const claim = readJsonRelative(`${base}/claim.json`);
    const evidence = readJsonRelative(`${base}/evidence.json`);
    const context = readJsonRelative(`${base}/context.json`);
    const expected = readJsonRelative(`${base}/expected.json`) as {
      validation: {
        claimSchemaValid: boolean;
        evidenceSchemaValid: boolean;
        contextSchemaValid: boolean;
      };
    };
    assert.equal(
      validateAgainstJsonSchema(claim, claimSchema).length === 0,
      expected.validation.claimSchemaValid,
      `${entry.id} claim`,
    );
    assert.equal(
      validateAgainstJsonSchema(evidence, evidenceSchema).length === 0,
      expected.validation.evidenceSchemaValid,
      `${entry.id} evidence`,
    );
    assert.equal(
      validateAgainstJsonSchema(context, contextSchema).length === 0,
      expected.validation.contextSchemaValid,
      `${entry.id} context`,
    );
  }
});

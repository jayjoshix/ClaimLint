import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkClaim } from '../src/check.js';
import {
  digestCheckReport,
  digestClaimSpec,
  digestEvaluationContext,
  digestEvidenceSet,
  digestResolutionResult,
  digestTrace,
} from '../src/identity.js';
import type { ClaimSpecV1, EvidenceSet } from '../src/model.js';
import { resolve } from '../src/resolver.js';

function readJson(rel: string): unknown {
  return JSON.parse(
    readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8'),
  ) as unknown;
}

function permuteKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(permuteKeys);
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).reverse();
    return Object.fromEntries(entries.map(([k, v]) => [k, permuteKeys(v)]));
  }
  return value;
}

test('ClaimSpecV1 digest matches baseline specDigest, is key/source/offset invariant, and detects mutations', () => {
  const hardened = readJson('examples/hardened-demo.json') as ClaimSpecV1;
  const broken = readJson('examples/broken-demo.json') as ClaimSpecV1;

  assert.equal(
    digestClaimSpec(hardened),
    '75f3ffc4132bdacb086f6e1582492032969180b39efb75d0449e6cd3baf47663',
  );
  assert.equal(
    digestClaimSpec(broken),
    'c7d95f6cba97486bf8f360655e95e7a565a1c4011feaf545dfe9fedfaf2a6010',
  );

  const permuted = permuteKeys(structuredClone(hardened)) as ClaimSpecV1;
  permuted.sources.reverse();
  permuted.timing.settlementAt = '2027-02-04T05:30:00+05:30';
  assert.equal(digestClaimSpec(permuted), digestClaimSpec(hardened));
  assert.equal(
    digestClaimSpec(permuted),
    checkClaim(hardened, { runs: 1 }).specDigest,
  );

  const mutated = structuredClone(hardened);
  mutated.condition.strike = '31.01';
  assert.notEqual(digestClaimSpec(mutated), digestClaimSpec(hardened));
});

test('EvidenceSet digest is key/array/duplicate/offset invariant while preserving conflicting IDs', () => {
  const base = readJson('examples/evidence/exact-strike.json') as EvidenceSet;
  const firstDigest = digestEvidenceSet(base);
  assert.equal(digestEvidenceSet(base), firstDigest);

  // Omitted events defaults to [], offset-equivalent instants normalize, key order ignored
  const equiv1 = {
    observations: [
      {
        ...(permuteKeys(base.observations[0]) as Record<string, unknown>),
        publishedAt: '2027-01-28T17:30:00+05:30',
      },
    ],
  };
  assert.equal(digestEvidenceSet(equiv1), firstDigest);

  // Exact duplicate collapses cleanly
  const duplicated = {
    observations: [
      ...base.observations,
      structuredClone(base.observations[0]!),
    ],
    events: [],
  };
  assert.equal(digestEvidenceSet(duplicated), firstDigest);

  // Two distinct observations: array order does not change digest
  const obs2 = {
    ...structuredClone(base.observations[0]!),
    id: 'release-v2',
    value: '32000',
  };
  assert.equal(
    digestEvidenceSet({
      observations: [base.observations[0]!, obs2],
      events: [],
    }),
    digestEvidenceSet({
      observations: [obs2, base.observations[0]!],
      events: [],
    }),
  );

  // Conflicting payloads sharing the same ID remain distinct from single observation
  const conflicting = {
    observations: [
      base.observations[0]!,
      { ...structuredClone(base.observations[0]!), value: '32000' },
    ],
    events: [],
  };
  assert.notEqual(digestEvidenceSet(conflicting), firstDigest);
});

test('EvaluationContext digest normalizes offsets and preserves explicit settlementAttemptAt distinction', () => {
  const a = { asOf: '2027-02-05T12:00:00Z' };
  const b = { asOf: '2027-02-05T17:30:00+05:30' };
  assert.equal(digestEvaluationContext(a), digestEvaluationContext(b));

  const withAttempt = {
    asOf: '2027-02-05T12:00:00Z',
    settlementAttemptAt: '2027-02-05T12:00:00Z',
  };
  assert.notEqual(
    digestEvaluationContext(a),
    digestEvaluationContext(withAttempt),
  );
  assert.equal(
    digestEvaluationContext(permuteKeys(withAttempt)),
    digestEvaluationContext(withAttempt),
  );
});

test('ResolutionResult semantic digest ignores engineVersion/trace and detects semantic changes', () => {
  const hardened = readJson('examples/hardened-demo.json');
  const evidence = readJson('examples/evidence/exact-strike.json');
  const result = resolve(hardened, evidence, {
    asOf: '2027-02-05T12:00:00Z',
  });

  const digestA = digestResolutionResult(result);
  const modifiedNonSemantic = {
    ...structuredClone(result),
    engineVersion: '9.9.9',
    trace: [],
  };
  assert.equal(digestResolutionResult(modifiedNonSemantic), digestA);

  const reorderedEvidence = {
    ...structuredClone(result),
    evidenceUsed: ['b', 'a'],
  };
  const reorderedEvidence2 = {
    ...structuredClone(result),
    evidenceUsed: ['a', 'b', 'a'],
  };
  assert.equal(
    digestResolutionResult(reorderedEvidence),
    digestResolutionResult(reorderedEvidence2),
  );

  const mutatedStatus = { ...structuredClone(result), status: 'YES' as const };
  assert.notEqual(digestResolutionResult(mutatedStatus), digestA);
});

test('Trace and CheckReport digests are deterministic and key-order invariant', () => {
  const hardened = readJson('examples/hardened-demo.json');
  const evidence = readJson('examples/evidence/exact-strike.json');
  const result = resolve(hardened, evidence, {
    asOf: '2027-02-05T12:00:00Z',
  });
  assert.equal(
    digestTrace(result.trace),
    digestTrace(permuteKeys(result.trace) as typeof result.trace),
  );

  const report = checkClaim(hardened, { runs: 2, seed: 18472941 });
  assert.equal(
    digestCheckReport(report),
    digestCheckReport(permuteKeys(report) as typeof report),
  );
});

test('digest helpers reject invalid inputs instead of hashing unvalidated data', () => {
  assert.throws(() => digestClaimSpec({}), /Invalid ClaimSpecV1/);
  assert.throws(() => digestEvidenceSet({}), /Invalid EvidenceSet/);
  assert.throws(
    () => digestEvaluationContext({ asOf: 'not-a-date' }),
    /Invalid EvaluationContext/,
  );
});

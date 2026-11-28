import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { canonicalJson, digest } from '../src/canonical.js';
import {
  canonicalClaimSpec,
  canonicalEvaluationContext,
  canonicalEvidenceSet,
  digestClaimSpec,
  digestEvaluationContext,
  digestEvidenceSet,
} from '../src/identity.js';

test('canonicalJson edge cases match Python reference digests', () => {
  const edgeRawEmpty = {
    '': '',
    z: 1,
    a: {
      '': 'empty',
      '\uFFFF': 3,
      '\uE000': 2,
      '\uD83D\uDE00': 1,
    },
  };
  assert.equal(
    canonicalJson(edgeRawEmpty),
    '{"":"","a":{"":"empty","\uD83D\uDE00":1,"\uE000":2,"\uFFFF":3},"z":1}',
  );
  assert.equal(
    digest(edgeRawEmpty),
    '85262643048f9dd5ad625ad58def99e409ba626a79b9281f8f6048507788ae62',
  );

  // Explicit null is preserved while omitted/undefined properties are absent.
  const omitted: Record<string, unknown> = { a: 1, b: undefined };
  const explicitNull: Record<string, unknown> = { a: 1, b: null };
  assert.equal(canonicalJson(omitted), '{"a":1}');
  assert.equal(
    digest(omitted),
    '015abd7f5cc57a2dd94b7590f04ad8084273905ee33ec5cebeae62276a97f862',
  );
  assert.equal(canonicalJson(explicitNull), '{"a":1,"b":null}');
  assert.equal(
    digest(explicitNull),
    '46e0ff59f6164548317489fbea1133a48f7a83c325c3535e44559c9619afb76b',
  );

  // Arrays keep order while nested objects sort keys cleanly across depths.
  const arr = [
    { z: 1, a: 2 },
    { b: 1, a: 0 },
  ];
  assert.equal(canonicalJson(arr), '[{"a":2,"z":1},{"a":0,"b":1}]');
  assert.equal(
    digest(arr),
    '02ff02e890d95abac31aa7d50e0b8410d47d9c515426159641fd99df084e4532',
  );

  const deep = { d: { c: { b: { a: '' } } } };
  assert.equal(canonicalJson(deep), '{"d":{"c":{"b":{"a":""}}}}');
  assert.equal(
    digest(deep),
    '8eafe28bc0575ffdb16bf1ad435a10b44999756e99d6b2dca1807beca4e536b4',
  );
});

test('evidence deduplication, same-ID conflicts, offsets, and >2^53 decimals match Python digests', () => {
  const obsBase = {
    id: 'o1',
    sourceId: 'issuer',
    entityId: 'northstar',
    metricId: 'cloud-net-sales',
    definitionId: 'cloud-net-sales-v1',
    value: '90071992547409931234567890.000000001',
    unit: 'USD_billion' as const,
    reportingPeriod: {
      id: 'FY2026-Q4',
      start: '2026-10-01T00:00:00Z',
      end: '2027-01-01T00:00:00Z',
      calendar: 'northstar-fiscal-2026-v1',
    },
    publishedAt: '2027-01-20T05:30:00.500000000+05:30',
    availableAt: '2027-01-20T00:01:00Z',
    status: 'final' as const,
  };
  const evDup = {
    observations: [
      obsBase,
      { ...obsBase, publishedAt: '2027-01-20T00:00:00.5Z' },
    ],
    events: [],
  };
  assert.equal(canonicalEvidenceSet(evDup).observations.length, 1);
  assert.equal(
    digestEvidenceSet(evDup),
    'c8b83c13a791bd5c4675d9f8adf5dbcd42b94d946d7cb70ef3af2d3355a4a7f9',
  );

  const evConflict = {
    observations: [
      obsBase,
      {
        ...obsBase,
        publishedAt: '2027-01-20T00:00:00.5Z',
        value: '90071992547409931234567890.000000002',
      },
    ],
    events: [],
  };
  assert.equal(canonicalEvidenceSet(evConflict).observations.length, 2);
  assert.equal(
    digestEvidenceSet(evConflict),
    '77d4046a03821141d60829640367eb362f2a0ed2ab7e14bb715f495de501a9e2',
  );

  const ctxFrac = { asOf: '2027-02-04T05:30:00.250000000+05:30' };
  assert.equal(
    canonicalJson(canonicalEvaluationContext(ctxFrac)),
    '{"asOf":"2027-02-04T00:00:00.25Z"}',
  );
  assert.equal(
    digestEvaluationContext(ctxFrac),
    '44236230bcf81302bf241cb52becb5f9561bf73a0b6e0d97ac21914ff48b53bf',
  );

  const hardened = JSON.parse(
    readFileSync(
      new URL('../examples/hardened-demo.json', import.meta.url),
      'utf8',
    ),
  ) as Record<string, unknown>;
  const utcSpec = structuredClone(hardened);
  (utcSpec.condition as Record<string, unknown>).strike =
    '90071992547409931234567890.000000001';
  const offsetSpec = structuredClone(utcSpec);
  (offsetSpec.timing as Record<string, unknown>).observationStart =
    '2026-10-01T05:30:00.000000000+05:30';
  (
    (offsetSpec.reference as Record<string, unknown>).reportingPeriod as Record<
      string,
      unknown
    >
  ).start = '2026-09-30T19:00:00-05:00';
  assert.equal(digestClaimSpec(utcSpec), digestClaimSpec(offsetSpec));
  assert.equal(
    canonicalClaimSpec(offsetSpec).condition.strike,
    '90071992547409931234567890.000000001',
  );
});

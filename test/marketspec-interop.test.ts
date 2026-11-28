import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  adaptMarketSpecContract,
  adaptMarketSpecEvidence,
  MARKETSPEC_SCHEMA_VERSION,
  MARKETSPEC_UPSTREAM_REVISION,
  MarketSpecAdapterError,
  verifyMarketSpecEquivalence,
} from '../interop/marketspec/adapter.js';
import {
  corpusDirectory,
  runMarketSpecInteropDemo,
} from '../interop/marketspec/demo.js';
import { resolve } from '../src/resolver.js';

function loadBaseContract(): Record<string, unknown> {
  return {
    schema_version: '0.1',
    market_id: 'interop-base',
    event_id: 'threshold-check',
    predicate: { operator: 'above', threshold: '100.50' },
    window: {
      start: '2026-09-19T00:00:00Z',
      end: '2026-09-20T00:00:00Z',
      timezone: 'UTC',
    },
    source: { id: 'official-feed', field: 'value' },
    aggregation: 'last',
    sampling: 'all',
    revision_policy: 'final_only',
    tie_behavior: 'no',
    fallback: 'unknown',
    outcomes: {
      yes: 'YES',
      no: 'NO',
      unknown: 'UNKNOWN',
      invalid: 'INVALID',
    },
  };
}

test('pinned MarketSpec upstream corpus passes all supported cases and rejects unsupported cases cleanly', () => {
  assert.equal(MARKETSPEC_SCHEMA_VERSION, '0.1');
  assert.equal(
    MARKETSPEC_UPSTREAM_REVISION,
    '40c82f85b6a461f6b9f9c6478ce207921bd666d3',
  );

  const summary = runMarketSpecInteropDemo();
  assert.deepEqual(summary.failures, []);
  assert.equal(summary.supportedTotal, 9);
  assert.equal(summary.supportedPassed, 9);
  assert.equal(summary.rejectedTotal, 9);
  assert.equal(summary.rejectedPassed, 9);
  assert.equal(summary.adversarialCheckVerdict, 'COUNTEREXAMPLE_FOUND');
  assert.ok(summary.adversarialGapScenarios.includes('missing-publication'));
  assert.ok(summary.adversarialGapScenarios.includes('metric-discontinuation'));
});

test('adapter preserves exact decimal strings, offsets, and adapter provenance without silent drops', () => {
  const contract = {
    ...loadBaseContract(),
    predicate: { operator: 'below', threshold: '0.001000' },
    tie_behavior: 'yes',
    window: {
      start: '2026-10-01T00:00:00-04:00',
      end: '2026-10-02T00:00:00-04:00',
      timezone: 'America/New_York',
    },
    revision_policy: 'latest',
  };

  const adapted = adaptMarketSpecContract(contract);
  assert.equal(adapted.claimSpec.condition.comparator, '<=');
  assert.equal(adapted.claimSpec.condition.strike, '0.001');
  assert.equal(
    adapted.claimSpec.reference.reportingPeriod.start,
    '2026-10-01T04:00:00.000000Z',
  );
  assert.equal(
    adapted.provenanceManifest.adapter?.upstreamRevision,
    MARKETSPEC_UPSTREAM_REVISION,
  );
  assert.equal(
    adapted.provenanceManifest.adapter?.sourceDigest,
    adapted.sourceDigest,
  );

  const evidence = adaptMarketSpecEvidence(
    adapted,
    [
      {
        source_id: 'official-feed',
        field: 'value',
        observed_at: '2026-10-01T12:00:00-04:00',
        value: '0.0010',
        final: false,
        revision: 1,
      },
      {
        source_id: 'official-feed',
        field: 'value',
        observed_at: '2026-10-01T12:00:00-04:00',
        value: '0.00100',
        final: false,
        revision: 2,
      },
    ],
    adapted.claimSpec,
  );

  const eq = verifyMarketSpecEquivalence(
    adapted,
    evidence,
    'yes',
    'threshold_tie',
  );
  assert.equal(eq.comparison.equivalent, true);
  assert.equal(eq.resolution.status, 'YES');
});

test('adapter fails closed on naive timestamps, binary floats, unknown keys, bad IANA zones, and multi-timestamp series', () => {
  // 1. Naive datetime
  const naive = loadBaseContract();
  (naive.window as Record<string, unknown>).start = '2026-09-19T00:00:00';
  assert.throws(
    () => adaptMarketSpecContract(naive),
    (err: unknown) =>
      err instanceof MarketSpecAdapterError && err.code === 'INVALID_TIMESTAMP',
  );

  // 2. Leap second :60
  const leap = loadBaseContract();
  (leap.window as Record<string, unknown>).end = '2026-09-20T23:59:60Z';
  assert.throws(
    () => adaptMarketSpecContract(leap),
    (err: unknown) =>
      err instanceof MarketSpecAdapterError && err.code === 'INVALID_TIMESTAMP',
  );

  // 3. Invalid IANA timezone
  const badTz = loadBaseContract();
  (badTz.window as Record<string, unknown>).timezone = 'Mars/Olympus';
  assert.throws(
    () => adaptMarketSpecContract(badTz),
    (err: unknown) =>
      err instanceof MarketSpecAdapterError && err.code === 'INVALID_TIMEZONE',
  );

  // 4. Extra unmodeled contract key
  const extraField = { ...loadBaseContract(), custom_rule: 'ignore-ties' };
  assert.throws(
    () => adaptMarketSpecContract(extraField),
    (err: unknown) =>
      err instanceof MarketSpecAdapterError &&
      err.code === 'INVALID_MARKETSPEC_SHAPE',
  );

  // 5. Binary float threshold or evidence value
  const floatThreshold = loadBaseContract();
  (floatThreshold.predicate as Record<string, unknown>).threshold = 100.5;
  assert.throws(
    () => adaptMarketSpecContract(floatThreshold),
    (err: unknown) =>
      err instanceof MarketSpecAdapterError && err.code === 'INVALID_DECIMAL',
  );

  const valid = adaptMarketSpecContract(loadBaseContract());
  assert.throws(
    () =>
      adaptMarketSpecEvidence(
        valid,
        [
          {
            source_id: 'official-feed',
            field: 'value',
            observed_at: '2026-09-19T12:00:00Z',
            value: 101.25,
            final: true,
            revision: 1,
          },
        ],
        valid.claimSpec,
      ),
    (err: unknown) =>
      err instanceof MarketSpecAdapterError && err.code === 'INVALID_DECIMAL',
  );

  // 6. Conflicting evidence at different (observed_at) within window fails closed
  const corpus = JSON.parse(
    readFileSync(path.join(corpusDirectory(), 'rejected.json'), 'utf8'),
  ) as {
    cases: Array<{ id: string; contract: unknown; evidence?: unknown }>;
  };
  const dstCase = corpus.cases.find(
    (c) => c.id === 'golden-dst-boundaries-multi-timestamp',
  );
  assert.ok(dstCase);
  const dstContract = adaptMarketSpecContract(dstCase.contract);
  assert.throws(
    () =>
      adaptMarketSpecEvidence(
        dstContract,
        dstCase.evidence,
        dstContract.claimSpec,
      ),
    (err: unknown) =>
      err instanceof MarketSpecAdapterError &&
      err.code === 'UNSUPPORTED_MULTI_TIMESTAMP_SERIES',
  );

  // 7. Out-of-window post-deadline observation rejects cleanly under latePublication='reject'
  const lateEvidence = adaptMarketSpecEvidence(
    valid,
    [
      {
        source_id: 'official-feed',
        field: 'value',
        observed_at: '2026-09-21T00:00:00Z',
        value: '200',
        final: true,
        revision: 1,
      },
    ],
    valid.claimSpec,
  );
  const lateRes = resolve(valid.claimSpec, lateEvidence.evidenceSet, {
    asOf: valid.claimSpec.timing.settlementAt,
  });
  assert.equal(lateRes.status, 'UNDEFINED');
  assert.deepEqual(lateRes.reasonCodes, ['MISSING_DATA_POLICY_MISSING']);

  // 8. Conflicting final flags at identical (observed_at, revision, value) fail closed
  const latestContract = adaptMarketSpecContract({
    ...loadBaseContract(),
    revision_policy: 'latest',
  });
  assert.throws(
    () =>
      adaptMarketSpecEvidence(
        latestContract,
        [
          {
            source_id: 'official-feed',
            field: 'value',
            observed_at: '2026-09-19T12:00:00Z',
            value: '101',
            final: true,
            revision: 1,
          },
          {
            source_id: 'official-feed',
            field: 'value',
            observed_at: '2026-09-19T12:00:00Z',
            value: '101',
            final: false,
            revision: 1,
          },
        ],
        latestContract.claimSpec,
      ),
    (err: unknown) =>
      err instanceof MarketSpecAdapterError && err.code === 'INVALID_EVIDENCE',
  );
});

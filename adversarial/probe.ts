import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { checkClaim } from '../src/check.js';
import { runConformance } from '../src/conformance.js';
import { compareDecimal, roundDecimal, shiftDecimal } from '../src/decimal.js';
import {
  ClaimSpecV1Schema,
  InstantSchema,
  type ClaimSpecV1,
  type EvidenceObservation,
  type WorldEvent,
} from '../src/model.js';
import {
  referenceCompare,
  referenceRound,
  referenceShift,
} from '../src/reference.js';
import { resolve } from '../src/resolver.js';
import { validateClaim } from '../src/validation.js';
import { runStatefulLifecycleSuite } from './stateful.js';

export type DetectionLayer =
  'conformance' | 'regression' | 'property' | 'oracle' | 'stateful';

export interface LayerOutcome {
  killed: boolean;
  reason?: string;
}

export interface ProbeOutput {
  loadedFrom: string;
  layers: Record<DetectionLayer, LayerOutcome>;
}

function readJson(rel: string): unknown {
  return JSON.parse(
    readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8'),
  ) as unknown;
}

function runLayer(fn: () => Promise<void> | void): Promise<LayerOutcome> {
  return Promise.resolve()
    .then(fn)
    .then(
      () => ({ killed: false }),
      (error: unknown) => ({
        killed: true,
        reason: error instanceof Error ? error.message : String(error),
      }),
    );
}

async function checkConformanceLayer(): Promise<void> {
  const corpusDir = fileURLToPath(
    new URL('../conformance/v1', import.meta.url),
  );
  const report = await runConformance({ corpusDir });
  assert.equal(
    report.failed,
    0,
    `Conformance failed (${report.failed}/${report.total}): ${report.results
      .filter((r) => r.status === 'FAIL')
      .map((r) => r.id)
      .join(', ')}`,
  );
}

function checkRegressionLayer(): void {
  const hardened = ClaimSpecV1Schema.parse(
    readJson('examples/hardened-demo.json'),
  );
  const broken = ClaimSpecV1Schema.parse(readJson('examples/broken-demo.json'));
  const ctx = { asOf: hardened.timing.settlementAt };
  const obs = (
    overrides: Partial<EvidenceObservation> = {},
  ): EvidenceObservation => ({
    id: 'obs-1',
    sourceId: 'issuer',
    entityId: hardened.reference.entityId,
    metricId: hardened.reference.metricId,
    definitionId: hardened.reference.definitionId,
    value: '32',
    unit: hardened.reference.unit,
    reportingPeriod: hardened.reference.reportingPeriod,
    publishedAt: '2027-01-20T00:00:00Z',
    availableAt: '2027-01-20T00:01:00Z',
    status: 'final',
    ...overrides,
  });

  // 1. All 6 comparators across below (-1), exact (0), above (+1)
  for (const [op, below, exact, above] of [
    ['>', 'NO', 'NO', 'YES'],
    ['>=', 'NO', 'YES', 'YES'],
    ['<', 'YES', 'NO', 'NO'],
    ['<=', 'YES', 'YES', 'NO'],
    ['==', 'NO', 'YES', 'NO'],
    ['!=', 'YES', 'NO', 'YES'],
  ] as const) {
    for (const [val, exp] of [
      ['30', below],
      ['31', exact],
      ['32', above],
    ] as const) {
      const s = structuredClone(hardened);
      s.condition.comparator = op;
      assert.equal(
        resolve(s, { observations: [obs({ value: val })], events: [] }, ctx)
          .status,
        exp,
        `comparator ${op} with ${val}`,
      );
    }
  }

  // 2. Temporal rules: publishedAt <= cutoff, availableAt <= cutoff, deadline inclusive, settlementAt inclusive, settlementAttemptAt, leap-second rejection
  const futurePub = obs({
    id: 'future-pub',
    value: '1',
    publishedAt: '2027-02-05T00:00:00Z',
    availableAt: '2027-01-20T00:00:00Z',
  });
  const baseNoFreeze = structuredClone(hardened);
  delete baseNoFreeze.policies.corrections;
  assert.equal(
    resolve(baseNoFreeze, { observations: [obs(), futurePub], events: [] }, ctx)
      .status,
    'YES',
    'future publishedAt with early availableAt must be excluded',
  );
  assert.equal(
    resolve(
      hardened,
      {
        observations: [
          obs({
            publishedAt: hardened.timing.publicationDeadline,
            availableAt: '2027-02-03T00:00:01Z',
          }),
        ],
        events: [],
      },
      ctx,
    ).status,
    'REVIEW_REQUIRED',
    'late availableAt must be excluded under freezeAtDetermination',
  );
  assert.equal(
    resolve(
      hardened,
      {
        observations: [
          obs({
            publishedAt: hardened.timing.publicationDeadline,
            availableAt: hardened.timing.publicationDeadline,
          }),
        ],
        events: [],
      },
      ctx,
    ).status,
    'YES',
    'publication at exact publicationDeadline is inclusive',
  );
  assert.equal(
    resolve(hardened, { observations: [obs()], events: [] }, ctx).status,
    'YES',
    'settlementAt is inclusive',
  );
  assert.equal(
    resolve(
      hardened,
      { observations: [obs()], events: [] },
      {
        asOf: '2027-02-05T00:00:00Z',
        settlementAttemptAt: '2027-02-03T00:00:00Z',
      },
    ).status,
    'PENDING',
    'historical settlementAttemptAt controls eligibility',
  );
  assert.equal(
    InstantSchema.safeParse('2016-12-31T23:59:60Z').success,
    false,
    'leap second must be rejected',
  );

  // 3. Source authority: priority order, missing sourceConflict, unactivated replacement, post-outage obs, lower-priority outage
  assert.equal(
    resolve(
      hardened,
      {
        observations: [
          obs({ value: '32' }),
          obs({ id: 'reg', sourceId: 'registry', value: '1' }),
        ],
        events: [],
      },
      ctx,
    ).status,
    'YES',
  );
  const noConflictPolicy = structuredClone(hardened);
  delete noConflictPolicy.policies.sourceConflict;
  assert.equal(
    resolve(
      noConflictPolicy,
      {
        observations: [
          obs({ value: '32' }),
          obs({ id: 'reg', sourceId: 'registry', value: '1' }),
        ],
        events: [],
      },
      ctx,
    ).status,
    'UNDEFINED',
  );
  assert.equal(
    resolve(
      hardened,
      { observations: [obs({ sourceId: 'archive', value: '32' })], events: [] },
      ctx,
    ).status,
    'REVIEW_REQUIRED',
    'untriggered replacement cannot enter authority',
  );
  const outageBeforeAvail: WorldEvent = {
    id: 'outage-1',
    sourceId: 'issuer',
    entityId: hardened.reference.entityId,
    type: 'sourceOutage',
    occurredAt: '2027-01-19T00:00:00Z',
    availableAt: '2027-01-19T00:00:00Z',
  };
  assert.equal(
    resolve(
      hardened,
      { observations: [obs()], events: [outageBeforeAvail] },
      ctx,
    ).status,
    'REVIEW_REQUIRED',
    'post-outage observation must be rejected',
  );
  const lowerOutage = resolve(
    hardened,
    {
      observations: [obs()],
      events: [{ ...outageBeforeAvail, sourceId: 'registry' }],
    },
    ctx,
  );
  assert.equal(
    lowerOutage.status,
    'YES',
    'lower-priority outage cannot override valid primary',
  );
  assert.deepEqual(
    lowerOutage.evidenceUsed,
    ['obs-1'],
    'irrelevant lower-priority outage must not pollute evidenceUsed',
  );

  // 4. Revisions & finality: supersession, alias coalescing, missing parent, backward-time, sibling chain before review, latestUntilSettlement
  const rev = obs({
    id: 'obs-2',
    revises: 'obs-1',
    value: '30',
    publishedAt: '2027-01-21T00:00:00Z',
    availableAt: '2027-01-21T00:01:00Z',
  });
  assert.equal(
    resolve(hardened, { observations: [obs(), rev], events: [] }, ctx).status,
    'NO',
  );
  assert.equal(
    resolve(
      hardened,
      {
        observations: [obs({ id: '0-copy' }), obs(), rev],
        events: [],
      },
      ctx,
    ).status,
    'NO',
    'alias copy cannot resurrect superseded parent',
  );
  assert.equal(
    resolve(
      hardened,
      {
        observations: [obs({ revises: 'absent' })],
        events: [],
      },
      ctx,
    ).reasonCodes[0],
    'EVIDENCE_INTEGRITY',
  );
  assert.equal(
    resolve(
      hardened,
      {
        observations: [
          obs(),
          obs({
            id: 'backward',
            revises: 'obs-1',
            publishedAt: '2027-01-19T00:00:00Z',
            availableAt: '2027-01-19T00:01:00Z',
          }),
        ],
        events: [],
      },
      ctx,
    ).reasonCodes[0],
    'EVIDENCE_INTEGRITY',
  );
  const corrReview = structuredClone(hardened);
  corrReview.policies.corrections = 'review';
  assert.equal(
    resolve(
      corrReview,
      {
        observations: [obs(), rev, obs({ id: 'z-bad', revises: 'missing' })],
        events: [],
      },
      ctx,
    ).reasonCodes[0],
    'EVIDENCE_INTEGRITY',
    'correction review must validate sibling chains first',
  );

  const postDet = obs({
    id: 'obs-late-avail',
    revises: 'obs-1',
    value: '30',
    publishedAt: '2027-01-21T00:00:00Z',
    availableAt: '2027-02-03T12:00:00Z',
  });
  assert.equal(
    resolve(hardened, { observations: [obs(), postDet], events: [] }, ctx)
      .status,
    'YES',
    'freezeAtDetermination excludes post-determination availability',
  );
  const untilSettle = structuredClone(hardened);
  untilSettle.policies.corrections = 'latestUntilSettlement';
  assert.equal(
    resolve(untilSettle, { observations: [obs(), postDet], events: [] }, ctx)
      .status,
    'NO',
    'latestUntilSettlement admits pre-settlement availability',
  );
  const acceptUntilDet = structuredClone(untilSettle);
  acceptUntilDet.policies.latePublication = 'acceptUntilDetermination';
  assert.equal(
    resolve(
      acceptUntilDet,
      {
        observations: [
          obs({
            publishedAt: '2027-02-03T12:00:00Z',
            availableAt: '2027-02-03T12:00:00Z',
          }),
        ],
        events: [],
      },
      ctx,
    ).status,
    'REVIEW_REQUIRED',
    'latestUntilSettlement must not expand acceptUntilDetermination publication cap past determinationAt',
  );

  // 5. Numeric, units, validation & policies
  assert.equal(roundDecimal('31.05', 1, 'halfEven'), '31');
  assert.equal(
    resolve(
      hardened,
      {
        observations: [obs({ value: '31.04' })],
        events: [],
      },
      ctx,
    ).status,
    'NO',
    'halfEven rounding turns 31.04 to 31 -> NO for > 31',
  );
  assert.equal(
    resolve(
      hardened,
      {
        observations: [obs({ value: '32000', unit: 'USD_million' })],
        events: [],
      },
      ctx,
    ).status,
    'YES',
    'USD_million converts at 10^6',
  );
  const noUnitsPolicy = structuredClone(hardened);
  delete noUnitsPolicy.policies.units;
  assert.equal(
    resolve(
      noUnitsPolicy,
      {
        observations: [obs({ value: '32000', unit: 'USD_million' })],
        events: [],
      },
      ctx,
    ).status,
    'UNDEFINED',
  );
  assert.equal(
    compareDecimal('9007199254740993', '9007199254740992'),
    1,
    'exact integer comparison beyond Number.MAX_SAFE_INTEGER',
  );
  assert.equal(
    compareDecimal(
      '900719925474099312345678901234567890.000000000000000001',
      '900719925474099312345678901234567890.000000000000000002',
    ),
    -1,
    'bigint comparison beyond IEEE-754 precision',
  );
  assert.equal(
    resolve(broken, { observations: [], events: [] }, ctx).status,
    'UNDEFINED',
  );
  assert.equal(
    resolve(
      hardened,
      { observations: [obs({ status: 'provisional' })], events: [] },
      ctx,
    ).status,
    'REVIEW_REQUIRED',
  );
  const cyclic = structuredClone(hardened) as ClaimSpecV1;
  cyclic.sources[0]!.replaces = 'archive';
  assert.equal(validateClaim(cyclic).valid, false);
  assert.equal(
    resolve(
      hardened,
      {
        observations: [obs()],
        events: [
          {
            ...outageBeforeAvail,
            type: 'corporateAction',
            occurredAt: '2026-12-15T00:00:00Z',
          },
        ],
      },
      ctx,
    ).status,
    'REVIEW_REQUIRED',
  );
}

function checkPropertyLayer(runsMultiplier: number): void {
  const hardened = ClaimSpecV1Schema.parse(
    readJson('examples/hardened-demo.json'),
  );
  const broken = ClaimSpecV1Schema.parse(readJson('examples/broken-demo.json'));

  const hReport = checkClaim(hardened, {
    runs: Math.round(12 * runsMultiplier),
    seed: 18472941,
  });
  assert.equal(
    hReport.verdict,
    'NO_COUNTEREXAMPLE_FOUND',
    `hardened property check failed: ${hReport.findings.map((f) => `${f.property}:${f.summary}`).join('; ')}`,
  );

  // Check EXACT_BOUNDARY across ==, !=, <, <=, >= comparators
  for (const op of ['==', '!=', '<', '<=', '>='] as const) {
    const s = structuredClone(hardened);
    s.condition.comparator = op;
    const r = checkClaim(s, {
      runs: Math.round(2 * runsMultiplier),
      seed: 18472941,
      property: 'EXACT_BOUNDARY',
    });
    assert.equal(
      r.verdict,
      'NO_COUNTEREXAMPLE_FOUND',
      `EXACT_BOUNDARY failed for ${op}`,
    );
  }

  const bReport = checkClaim(broken, {
    runs: Math.round(5 * runsMultiplier),
    seed: 18472941,
    property: 'TOTALITY',
  });
  assert.equal(bReport.verdict, 'COUNTEREXAMPLE_FOUND');
  for (const code of ['CL004', 'CL005', 'CL007', 'CL009', 'CL010']) {
    assert.ok(
      bReport.findings.some((f) => f.code === code),
      `broken spec missing expected finding ${code}`,
    );
  }
}

function checkOracleLayer(runsMultiplier: number): void {
  const encode = (n: bigint, scale: number): string => {
    if (n === 0n) return '0';
    const sign = n < 0n ? '-' : '';
    const digits = (n < 0n ? -n : n).toString().padStart(scale + 1, '0');
    const raw = scale
      ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}`
      : digits;
    return (
      sign +
      (raw.includes('.') ? raw.replace(/0+$/, '').replace(/\.$/, '') : raw)
    );
  };
  const floorDiv = (n: bigint, d: bigint): bigint =>
    n >= 0n ? n / d : -((-n + d - 1n) / d);
  const oracleRound = (
    n: bigint,
    scale: number,
    places: number,
    mode: 'halfEven' | 'halfUp' | 'truncate',
  ): string => {
    const numerator = n * 10n ** BigInt(places);
    const denominator = 10n ** BigInt(scale);
    const lower = floorDiv(numerator, denominator);
    const upper = lower + 1n;
    const toLower = numerator - lower * denominator;
    const toUpper = upper * denominator - numerator;
    let chosen: bigint;
    if (toLower === 0n) chosen = lower;
    else if (mode === 'truncate') chosen = n < 0n ? upper : lower;
    else if (toLower < toUpper) chosen = lower;
    else if (toLower > toUpper) chosen = upper;
    else if (mode === 'halfEven') chosen = lower % 2n === 0n ? lower : upper;
    else chosen = n < 0n ? lower : upper;
    return encode(chosen, places);
  };

  // Explicit float-precision edge vectors and signed ties
  assert.equal(
    compareDecimal('9007199254740993', '9007199254740992'),
    referenceCompare('9007199254740993', '9007199254740992'),
  );
  assert.equal(
    compareDecimal(
      '900719925474099312345678901234567890.000000000000000001',
      '900719925474099312345678901234567890.000000000000000002',
    ),
    referenceCompare(
      '900719925474099312345678901234567890.000000000000000001',
      '900719925474099312345678901234567890.000000000000000002',
    ),
  );
  assert.equal(
    roundDecimal('31.05', 1, 'halfEven'),
    referenceRound('31.05', 1, 'halfEven'),
  );
  assert.equal(
    roundDecimal('-2.5', 0, 'halfEven'),
    referenceRound('-2.5', 0, 'halfEven'),
  );
  assert.equal(shiftDecimal('31000', -3), referenceShift('31000', -3));

  const rational = fc.record({
    n: fc.bigInt({ min: -(10n ** 60n), max: 10n ** 60n }),
    scale: fc.integer({ min: 0, max: 65 }),
  });
  fc.assert(
    fc.property(
      rational,
      rational,
      fc.integer({ min: -9, max: 9 }),
      fc.integer({ min: 0, max: 36 }),
      fc.constantFrom(
        'halfEven' as const,
        'halfUp' as const,
        'truncate' as const,
      ),
      (a, b, power, places, mode) => {
        const left = encode(a.n, a.scale);
        const right = encode(b.n, b.scale);
        const diff =
          a.n * 10n ** BigInt(b.scale) - b.n * 10n ** BigInt(a.scale);
        assert.equal(
          compareDecimal(left, right),
          diff < 0n ? -1 : diff > 0n ? 1 : 0,
        );
        const shifted =
          power <= a.scale
            ? encode(a.n, a.scale - power)
            : encode(a.n * 10n ** BigInt(power - a.scale), 0);
        assert.equal(shiftDecimal(left, power), shifted);
        assert.equal(
          roundDecimal(left, places, mode),
          oracleRound(a.n, a.scale, places, mode),
        );
      },
    ),
    { seed: 772019, numRuns: Math.round(30 * runsMultiplier) },
  );
}

function checkStatefulLayer(statefulRuns: number): void {
  const report = runStatefulLifecycleSuite({
    runs: statefulRuns,
    seed: 20261127,
  });
  assert.equal(
    report.passed,
    true,
    report.counterexample?.error ?? 'Stateful lifecycle check failed',
  );
}

async function main(): Promise<void> {
  const expectedDir = process.env.CLAIMLINT_MUTANT_ROOT;
  const selfDir = dirname(dirname(fileURLToPath(import.meta.url)));
  if (expectedDir) {
    assert.equal(
      resolvePath(selfDir).toLowerCase(),
      resolvePath(expectedDir).toLowerCase(),
      `Probe loaded from unexpected directory ${selfDir} !== ${expectedDir}`,
    );
  }
  const statefulRuns = Number(
    process.env.CLAIMLINT_PROBE_STATEFUL_RUNS ?? '350',
  );
  const runsMultiplier = Number(process.env.CLAIMLINT_PROBE_MULTIPLIER ?? '1');

  const [conformance, regression, property, oracle, stateful] =
    await Promise.all([
      runLayer(checkConformanceLayer),
      runLayer(() => checkRegressionLayer()),
      runLayer(() => checkPropertyLayer(runsMultiplier)),
      runLayer(() => checkOracleLayer(runsMultiplier)),
      runLayer(() => checkStatefulLayer(statefulRuns)),
    ]);

  const output: ProbeOutput = {
    loadedFrom: selfDir,
    layers: {
      conformance,
      regression,
      property,
      oracle,
      stateful,
    },
  };
  process.stdout.write(`${JSON.stringify(output)}\n`);
}

await main();

/**
 * Explicit non-conformance targeted differential edge corpus verifying
 * TS-vs-Python agreement and normative mutation detection across every mutant.
 */

export interface TargetedDifferentialCase {
  id: string;
  mutantIds: readonly string[];
  category: string;
  description: string;
  expectedNormativeDivergence: string;
  spec: unknown;
  evidence: unknown;
  context: unknown;
}

const T = {
  start: '2027-01-01T00:00:00Z',
  end: '2027-04-01T00:00:00Z',
  inside: '2027-04-15T00:00:00Z',
  later: '2027-04-20T00:00:00Z',
  deadline: '2027-05-01T00:00:00Z',
  det: '2027-05-10T00:00:00Z',
  detPlus1ns: '2027-05-10T00:00:00.000000001Z',
  betweenDetSettle: '2027-05-12T00:00:00Z',
  settle: '2027-05-15T00:00:00Z',
  settleMinus1s: '2027-05-14T23:59:59Z',
  future: '2027-06-01T00:00:00Z',
} as const;

function baseSpec(
  overrides: {
    unit?: string;
    comparator?: string;
    strike?: string;
    sources?: Record<string, unknown>[];
    policies?: Record<string, unknown>;
  } = {},
): Record<string, unknown> {
  return {
    schemaVersion: '1.0',
    id: 'target-edge-claim',
    title: 'Targeted Differential Edge Spec',
    reference: {
      entityId: 'tgt-entity',
      entityName: 'Target Entity',
      metricId: 'tgt-metric',
      metricName: 'Target Metric',
      metricDefinition: 'Synthetic metric for targeted boundary verification',
      definitionId: 'def-v1',
      unit: overrides.unit ?? 'USD',
      reportingPeriod: {
        id: '2027-Q1',
        start: T.start,
        end: T.end,
        calendar: 'tgt-cal',
      },
    },
    condition: {
      comparator: overrides.comparator ?? '>',
      strike: overrides.strike ?? '31',
    },
    sources: overrides.sources ?? [
      { id: 'primary', name: 'Primary', priority: 1 },
      { id: 'secondary', name: 'Secondary', priority: 2 },
      { id: 'backup', name: 'Backup', priority: 3, replaces: 'primary' },
    ],
    timing: {
      observationStart: T.start,
      observationEnd: T.end,
      publicationDeadline: T.deadline,
      determinationAt: T.det,
      settlementAt: T.settle,
    },
    policies: overrides.policies ?? {
      missingData: 'review',
      latePublication: 'acceptUntilDetermination',
      sourceConflict: 'precedence',
      corrections: 'freezeAtDetermination',
      sourceReplacement: 'fallback',
      provisional: 'finalOnly',
      units: 'exact',
      dispute: {
        processId: 'target-review-v1',
        description: 'Targeted differential boundary dispute policy.',
      },
    },
    payout: { currency: 'USD', yes: '1', no: '0' },
  };
}

function makeObs(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 'obs-1',
    sourceId: 'primary',
    entityId: 'tgt-entity',
    metricId: 'tgt-metric',
    definitionId: 'def-v1',
    value: '32',
    unit: 'USD',
    reportingPeriod: {
      id: '2027-Q1',
      start: T.start,
      end: T.end,
      calendar: 'tgt-cal',
    },
    publishedAt: T.inside,
    availableAt: T.inside,
    status: 'final',
    ...overrides,
  };
}

function makeEvt(
  type: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: `evt-${type}`,
    sourceId: 'primary',
    entityId: 'tgt-entity',
    metricId: 'tgt-metric',
    type,
    occurredAt: T.end,
    availableAt: T.end,
    ...overrides,
  };
}

const atSettle = { asOf: T.settle };

export function buildTargetedDifferentialCorpus(): TargetedDifferentialCase[] {
  return [
    {
      id: 'target-cmp-eq-gt',
      mutantIds: ['CMP001'],
      category: 'comparator',
      description: 'Strict > at exact equality with strike',
      expectedNormativeDivergence: 'status NO diverges to YES',
      spec: baseSpec({ comparator: '>', strike: '31' }),
      evidence: { observations: [makeObs({ value: '31' })], events: [] },
      context: atSettle,
    },
    {
      id: 'target-cmp-eq-gte',
      mutantIds: ['CMP002'],
      category: 'comparator',
      description: 'Inclusive >= at exact equality with strike',
      expectedNormativeDivergence: 'status YES diverges to NO',
      spec: baseSpec({ comparator: '>=', strike: '31' }),
      evidence: { observations: [makeObs({ value: '31' })], events: [] },
      context: atSettle,
    },
    {
      id: 'target-cmp-eq-lt',
      mutantIds: ['CMP003'],
      category: 'comparator',
      description: 'Strict < at exact equality with strike',
      expectedNormativeDivergence: 'status NO diverges to YES',
      spec: baseSpec({ comparator: '<', strike: '31' }),
      evidence: { observations: [makeObs({ value: '31' })], events: [] },
      context: atSettle,
    },
    {
      id: 'target-cmp-eq-lte',
      mutantIds: ['CMP004'],
      category: 'comparator',
      description: 'Inclusive <= at exact equality with strike',
      expectedNormativeDivergence: 'status YES diverges to NO',
      spec: baseSpec({ comparator: '<=', strike: '31' }),
      evidence: { observations: [makeObs({ value: '31' })], events: [] },
      context: atSettle,
    },
    {
      id: 'target-cmp-above-eq',
      mutantIds: ['CMP005'],
      category: 'comparator',
      description: 'Equality == above strike detects >= mutation',
      expectedNormativeDivergence: 'status NO diverges to YES',
      spec: baseSpec({ comparator: '==', strike: '31' }),
      evidence: { observations: [makeObs({ value: '32' })], events: [] },
      context: atSettle,
    },
    {
      id: 'target-cmp-below-neq',
      mutantIds: ['CMP006'],
      category: 'comparator',
      description: 'Inequality != below strike detects > mutation',
      expectedNormativeDivergence: 'status YES diverges to NO',
      spec: baseSpec({ comparator: '!=', strike: '31' }),
      evidence: { observations: [makeObs({ value: '30' })], events: [] },
      context: atSettle,
    },
    {
      id: 'target-time-pub-visibility',
      mutantIds: ['TIME001'],
      category: 'temporal',
      description:
        'Observation published after cutoff with inconsistent earlier availableAt stays excluded',
      expectedNormativeDivergence:
        'REVIEW_REQUIRED/MISSING_DATA_REVIEW diverges to UNDEFINED/EVIDENCE_INTEGRITY',
      spec: baseSpec(),
      evidence: {
        observations: [
          makeObs({
            publishedAt: T.betweenDetSettle,
            availableAt: T.inside,
          }),
        ],
        events: [],
      },
      context: atSettle,
    },
    {
      id: 'target-time-avail-visibility',
      mutantIds: ['TIME002'],
      category: 'temporal',
      description:
        'Observation published on time but available 1ns after determinationAt cutoff is excluded',
      expectedNormativeDivergence:
        'REVIEW_REQUIRED/MISSING_DATA_REVIEW diverges to YES/CONDITION_EVALUATED',
      spec: baseSpec(),
      evidence: {
        observations: [
          makeObs({
            publishedAt: T.inside,
            availableAt: T.detPlus1ns,
          }),
        ],
        events: [],
      },
      context: atSettle,
    },
    {
      id: 'target-time-deadline-inclusive',
      mutantIds: ['TIME003'],
      category: 'temporal',
      description:
        'Publication exactly at publicationDeadline is on-time even under latePublication=reject',
      expectedNormativeDivergence:
        'YES/CONDITION_EVALUATED diverges to REVIEW_REQUIRED/MISSING_DATA_REVIEW',
      spec: baseSpec({
        policies: {
          missingData: 'review',
          latePublication: 'reject',
          sourceConflict: 'precedence',
          corrections: 'freezeAtDetermination',
          sourceReplacement: 'fallback',
          provisional: 'finalOnly',
          units: 'exact',
          dispute: { processId: 'target-review-v1', description: 'Dispute' },
        },
      }),
      evidence: {
        observations: [
          makeObs({
            publishedAt: T.deadline,
            availableAt: T.deadline,
          }),
        ],
        events: [],
      },
      context: atSettle,
    },
    {
      id: 'target-time-settle-inclusive',
      mutantIds: ['TIME004'],
      category: 'temporal',
      description:
        'Settlement eligibility starts inclusively at exact timing.settlementAt',
      expectedNormativeDivergence:
        'YES/CONDITION_EVALUATED diverges to PENDING/SETTLEMENT_NOT_ELIGIBLE',
      spec: baseSpec(),
      evidence: { observations: [makeObs()], events: [] },
      context: atSettle,
    },
    {
      id: 'target-time-historical-attempt',
      mutantIds: ['TIME005'],
      category: 'temporal',
      description:
        'Historical settlementAttemptAt overrides asOf as decisionAt',
      expectedNormativeDivergence:
        'PENDING/SETTLEMENT_NOT_ELIGIBLE diverges to YES/CONDITION_EVALUATED',
      spec: baseSpec(),
      evidence: { observations: [makeObs()], events: [] },
      context: { asOf: T.settle, settlementAttemptAt: T.det },
    },
    {
      id: 'target-time-leap-second-rejected',
      mutantIds: ['TIME006'],
      category: 'temporal',
      description: 'Unsupported :60 leap-second context timestamp is rejected',
      expectedNormativeDivergence:
        'contextSchemaValid=false/INVALID_CONTEXT diverges to contextSchemaValid=true',
      spec: baseSpec(),
      evidence: { observations: [], events: [] },
      context: { asOf: '2016-12-31T23:59:60Z' },
    },
    {
      id: 'target-auth-priority-order',
      mutantIds: ['AUTH001'],
      category: 'source-authority',
      description:
        'Lower integer priority (1) outranks higher integer priority (2)',
      expectedNormativeDivergence: 'YES diverges to NO when source sort flips',
      spec: baseSpec({ comparator: '>', strike: '31' }),
      evidence: {
        observations: [
          makeObs({ id: 'p', sourceId: 'primary', value: '32' }),
          makeObs({ id: 's', sourceId: 'secondary', value: '30' }),
        ],
        events: [],
      },
      context: atSettle,
    },
    {
      id: 'target-auth-missing-conflict-policy',
      mutantIds: ['AUTH002'],
      category: 'source-authority',
      description:
        'Omitted sourceConflict resolves UNDEFINED/SOURCE_CONFLICT_POLICY_MISSING on disagreement',
      expectedNormativeDivergence:
        'UNDEFINED/SOURCE_CONFLICT_POLICY_MISSING diverges to YES/CONDITION_EVALUATED',
      spec: baseSpec({
        policies: {
          missingData: 'review',
          latePublication: 'acceptUntilDetermination',
          corrections: 'freezeAtDetermination',
          sourceReplacement: 'fallback',
          provisional: 'finalOnly',
          units: 'exact',
          dispute: { processId: 'target-review-v1', description: 'Dispute' },
        },
      }),
      evidence: {
        observations: [
          makeObs({ id: 'p', sourceId: 'primary', value: '32' }),
          makeObs({ id: 's', sourceId: 'secondary', value: '30' }),
        ],
        events: [],
      },
      context: atSettle,
    },
    {
      id: 'target-auth-unactivated-fallback',
      mutantIds: ['AUTH003'],
      category: 'source-authority',
      description:
        'Replacement source stays inactive without predecessor outage event',
      expectedNormativeDivergence:
        'REVIEW_REQUIRED/MISSING_DATA_REVIEW diverges to YES/CONDITION_EVALUATED',
      spec: baseSpec(),
      evidence: {
        observations: [makeObs({ id: 'b', sourceId: 'backup', value: '32' })],
        events: [],
      },
      context: atSettle,
    },
    {
      id: 'target-auth-post-outage-rejected',
      mutantIds: ['AUTH004'],
      category: 'source-authority',
      description:
        'Primary observation retrieved after primary outage is rejected in favor of fallback',
      expectedNormativeDivergence: 'YES diverges to NO',
      spec: baseSpec(),
      evidence: {
        observations: [
          makeObs({
            id: 'p-post',
            sourceId: 'primary',
            value: '30',
            publishedAt: T.inside,
            availableAt: T.later,
          }),
          makeObs({
            id: 'b-ok',
            sourceId: 'backup',
            value: '32',
            publishedAt: T.later,
            availableAt: T.later,
          }),
        ],
        events: [
          makeEvt('sourceOutage', {
            occurredAt: T.inside,
            availableAt: T.inside,
          }),
        ],
      },
      context: atSettle,
    },
    {
      id: 'target-auth-lower-priority-outage',
      mutantIds: ['AUTH005'],
      category: 'source-authority',
      description:
        'Outage on lower-priority source does not pollute winning higher-priority evidenceUsed',
      expectedNormativeDivergence:
        'evidenceUsed=[p] diverges to include evt-sourceOutage',
      spec: baseSpec(),
      evidence: {
        observations: [makeObs({ id: 'p', sourceId: 'primary', value: '32' })],
        events: [makeEvt('sourceOutage', { sourceId: 'secondary' })],
      },
      context: atSettle,
    },
    {
      id: 'target-rev-supersedes-parent',
      mutantIds: ['REV001'],
      category: 'revision',
      description:
        'Valid revision supersedes parent rather than creating same-source conflict',
      expectedNormativeDivergence:
        'NO/CONDITION_EVALUATED diverges to UNDEFINED/SAME_SOURCE_CONFLICT',
      spec: baseSpec(),
      evidence: {
        observations: [
          makeObs({ id: 'o1', value: '32' }),
          makeObs({
            id: 'o2',
            revises: 'o1',
            value: '30',
            publishedAt: T.later,
            availableAt: T.later,
          }),
        ],
        events: [],
      },
      context: atSettle,
    },
    {
      id: 'target-rev-alias-coalesced',
      mutantIds: ['REV002'],
      category: 'revision',
      description:
        'Equivalent ingestion alias coalesces so revision over canonical ID does not conflict with alias copy',
      expectedNormativeDivergence:
        'NO/CONDITION_EVALUATED diverges to UNDEFINED/SAME_SOURCE_CONFLICT',
      spec: baseSpec(),
      evidence: {
        observations: [
          makeObs({ id: 'a1', value: '32' }),
          makeObs({ id: 'a2', value: '32' }),
          makeObs({
            id: 'o2',
            revises: 'a1',
            value: '30',
            publishedAt: T.later,
            availableAt: T.later,
          }),
        ],
        events: [],
      },
      context: atSettle,
    },
    {
      id: 'target-rev-cross-source-rejected',
      mutantIds: ['REV003'],
      category: 'revision',
      description: 'Cross-source revision link fails EVIDENCE_INTEGRITY',
      expectedNormativeDivergence:
        'UNDEFINED/EVIDENCE_INTEGRITY diverges to REVIEW_REQUIRED/SOURCE_CONFLICT_REVIEW',
      spec: baseSpec({
        policies: {
          missingData: 'review',
          latePublication: 'acceptUntilDetermination',
          sourceConflict: 'review',
          corrections: 'freezeAtDetermination',
          sourceReplacement: 'fallback',
          provisional: 'finalOnly',
          units: 'exact',
          dispute: { processId: 'target-review-v1', description: 'Dispute' },
        },
      }),
      evidence: {
        observations: [
          makeObs({ id: 'o1', sourceId: 'primary', value: '32' }),
          makeObs({
            id: 'o2',
            sourceId: 'secondary',
            revises: 'o1',
            value: '30',
            publishedAt: T.later,
            availableAt: T.later,
          }),
        ],
        events: [],
      },
      context: atSettle,
    },
    {
      id: 'target-rev-backward-timestamp',
      mutantIds: ['REV004'],
      category: 'revision',
      description:
        'Revision with publishedAt earlier than parent fails EVIDENCE_INTEGRITY',
      expectedNormativeDivergence:
        'UNDEFINED/EVIDENCE_INTEGRITY diverges to NO/CONDITION_EVALUATED',
      spec: baseSpec(),
      evidence: {
        observations: [
          makeObs({
            id: 'o1',
            value: '32',
            publishedAt: T.later,
            availableAt: T.later,
          }),
          makeObs({
            id: 'o2',
            revises: 'o1',
            value: '30',
            publishedAt: T.inside,
            availableAt: T.later,
          }),
        ],
        events: [],
      },
      context: atSettle,
    },
    {
      id: 'target-rev-review-integrity-order',
      mutantIds: ['REV005'],
      category: 'revision',
      description:
        'Broken revision chain under corrections=review resolves EVIDENCE_INTEGRITY before CORRECTION_REVIEW',
      expectedNormativeDivergence:
        'UNDEFINED/EVIDENCE_INTEGRITY diverges to REVIEW_REQUIRED/CORRECTION_REVIEW',
      spec: baseSpec({
        policies: {
          missingData: 'review',
          latePublication: 'acceptUntilDetermination',
          sourceConflict: 'precedence',
          corrections: 'review',
          sourceReplacement: 'fallback',
          provisional: 'finalOnly',
          units: 'exact',
          dispute: { processId: 'target-review-v1', description: 'Dispute' },
        },
      }),
      evidence: {
        observations: [makeObs({ id: 'o2', revises: 'missing-parent' })],
        events: [],
      },
      context: atSettle,
    },
    {
      id: 'target-fin-freeze-at-det',
      mutantIds: ['FIN001', 'FIN002'],
      category: 'finality',
      description:
        'freezeAtDetermination excludes retrieval strictly after determinationAt',
      expectedNormativeDivergence:
        'REVIEW_REQUIRED/MISSING_DATA_REVIEW diverges to YES/CONDITION_EVALUATED',
      spec: baseSpec(),
      evidence: {
        observations: [
          makeObs({
            publishedAt: T.deadline,
            availableAt: T.detPlus1ns,
          }),
        ],
        events: [],
      },
      context: atSettle,
    },
    {
      id: 'target-fin-latest-until-settle',
      mutantIds: ['FIN003'],
      category: 'finality',
      description:
        'latestUntilSettlement admits post-determination restatement available before settlementAt',
      expectedNormativeDivergence: 'YES (revised) diverges to NO (unrevised)',
      spec: baseSpec({
        policies: {
          missingData: 'review',
          latePublication: 'acceptUntilDetermination',
          sourceConflict: 'precedence',
          corrections: 'latestUntilSettlement',
          sourceReplacement: 'fallback',
          provisional: 'finalOnly',
          units: 'exact',
          dispute: { processId: 'target-review-v1', description: 'Dispute' },
        },
      }),
      evidence: {
        observations: [
          makeObs({ id: 'o1', value: '30' }),
          makeObs({
            id: 'o2',
            revises: 'o1',
            value: '32',
            publishedAt: T.deadline,
            availableAt: T.settleMinus1s,
          }),
        ],
        events: [],
      },
      context: atSettle,
    },
    {
      id: 'target-fin-accept-until-det-cutoff',
      mutantIds: ['FIN004'],
      category: 'finality',
      description:
        'acceptUntilDetermination rejects publications after determinationAt even under latestUntilSettlement',
      expectedNormativeDivergence:
        'REVIEW_REQUIRED/MISSING_DATA_REVIEW diverges to YES',
      spec: baseSpec({
        policies: {
          missingData: 'review',
          latePublication: 'acceptUntilDetermination',
          sourceConflict: 'precedence',
          corrections: 'latestUntilSettlement',
          sourceReplacement: 'fallback',
          provisional: 'finalOnly',
          units: 'exact',
          dispute: { processId: 'target-review-v1', description: 'Dispute' },
        },
      }),
      evidence: {
        observations: [
          makeObs({
            publishedAt: T.detPlus1ns,
            availableAt: T.detPlus1ns,
          }),
        ],
        events: [],
      },
      context: atSettle,
    },
    {
      id: 'target-round-half-even-positive-and-negative',
      mutantIds: ['ROUND001'],
      category: 'numeric-rounding',
      description:
        'Signed and unsigned exact halfEven rounding ties to even digit at strike',
      expectedNormativeDivergence:
        'YES (halfEven -2.5->-2 == -2) diverges to NO (halfUp -2.5->-3)',
      spec: baseSpec({
        comparator: '==',
        strike: '-2',
        policies: {
          missingData: 'review',
          latePublication: 'acceptUntilDetermination',
          sourceConflict: 'precedence',
          corrections: 'freezeAtDetermination',
          sourceReplacement: 'fallback',
          provisional: 'finalOnly',
          units: 'exact',
          rounding: { decimalPlaces: 0, mode: 'halfEven' },
          dispute: { processId: 'target-review-v1', description: 'Dispute' },
        },
      }),
      evidence: { observations: [makeObs({ value: '-2.5' })], events: [] },
      context: atSettle,
    },
    {
      id: 'target-round-half-even-positive-decimal',
      mutantIds: ['ROUND001', 'ROUND002'],
      category: 'numeric-rounding',
      description:
        'Rounding transform and halfEven tie at 31.05 with strike 31',
      expectedNormativeDivergence:
        'NO (31 > 31) diverges to YES (31.1 or 31.05 > 31)',
      spec: baseSpec({
        comparator: '>',
        strike: '31',
        policies: {
          missingData: 'review',
          latePublication: 'acceptUntilDetermination',
          sourceConflict: 'precedence',
          corrections: 'freezeAtDetermination',
          sourceReplacement: 'fallback',
          provisional: 'finalOnly',
          units: 'exact',
          rounding: { decimalPlaces: 1, mode: 'halfEven' },
          dispute: { processId: 'target-review-v1', description: 'Dispute' },
        },
      }),
      evidence: { observations: [makeObs({ value: '31.05' })], events: [] },
      context: atSettle,
    },
    {
      id: 'target-unit-usd-million-scale-crossing',
      mutantIds: ['UNIT001'],
      category: 'unit',
      description:
        'USD_million to USD conversion crosses strike between 10^3 and 10^6 scales',
      expectedNormativeDivergence:
        'YES (50000 > 1000) diverges to NO (50 > 1000)',
      spec: baseSpec({
        unit: 'USD',
        comparator: '>',
        strike: '1000',
        policies: {
          missingData: 'review',
          latePublication: 'acceptUntilDetermination',
          sourceConflict: 'precedence',
          corrections: 'freezeAtDetermination',
          sourceReplacement: 'fallback',
          provisional: 'finalOnly',
          units: 'convertUSD',
          dispute: { processId: 'target-review-v1', description: 'Dispute' },
        },
      }),
      evidence: {
        observations: [makeObs({ unit: 'USD_million', value: '0.05' })],
        events: [],
      },
      context: atSettle,
    },
    {
      id: 'target-unit-policy-missing',
      mutantIds: ['UNIT002'],
      category: 'unit',
      description:
        'Omitted policies.units produces UNDEFINED/UNIT_POLICY_MISSING on USD scale difference',
      expectedNormativeDivergence:
        'UNDEFINED/UNIT_POLICY_MISSING diverges to REVIEW_REQUIRED/MISSING_DATA_REVIEW',
      spec: baseSpec({
        unit: 'USD',
        policies: {
          missingData: 'review',
          latePublication: 'acceptUntilDetermination',
          sourceConflict: 'precedence',
          corrections: 'freezeAtDetermination',
          sourceReplacement: 'fallback',
          provisional: 'finalOnly',
          dispute: { processId: 'target-review-v1', description: 'Dispute' },
        },
      }),
      evidence: {
        observations: [makeObs({ unit: 'USD_million', value: '1' })],
        events: [],
      },
      context: atSettle,
    },
    {
      id: 'target-dec-beyond-ieee754',
      mutantIds: ['DEC001'],
      category: 'numeric-rounding',
      description:
        'Exact integer comparison distinguishes 9007199254740992 vs 9007199254740993',
      expectedNormativeDivergence:
        'NO diverges to YES when converted to IEEE-754 float',
      spec: baseSpec({ comparator: '==', strike: '9007199254740993' }),
      evidence: {
        observations: [makeObs({ value: '9007199254740992' })],
        events: [],
      },
      context: atSettle,
    },
    {
      id: 'target-val-missing-data-unset',
      mutantIds: ['VAL001'],
      category: 'validation-policy',
      description:
        'Omitted policies.missingData resolves UNDEFINED/MISSING_DATA_POLICY_MISSING on empty pool',
      expectedNormativeDivergence:
        'UNDEFINED/MISSING_DATA_POLICY_MISSING diverges to NO/MISSING_DATA_OUTCOME',
      spec: baseSpec({
        policies: {
          latePublication: 'acceptUntilDetermination',
          sourceConflict: 'precedence',
          corrections: 'freezeAtDetermination',
          sourceReplacement: 'fallback',
          provisional: 'finalOnly',
          units: 'exact',
          dispute: { processId: 'target-review-v1', description: 'Dispute' },
        },
      }),
      evidence: { observations: [], events: [] },
      context: atSettle,
    },
    {
      id: 'target-val-provisional-final-only',
      mutantIds: ['VAL002'],
      category: 'validation-policy',
      description: 'provisional=finalOnly excludes provisional observations',
      expectedNormativeDivergence:
        'REVIEW_REQUIRED/MISSING_DATA_REVIEW diverges to YES/CONDITION_EVALUATED',
      spec: baseSpec(),
      evidence: {
        observations: [makeObs({ status: 'provisional' })],
        events: [],
      },
      context: atSettle,
    },
    {
      id: 'target-val-cyclic-replacement',
      mutantIds: ['VAL003'],
      category: 'validation-policy',
      description:
        'Cyclic source replacement graph triggers CL003/INVALID_SPEC',
      expectedNormativeDivergence:
        'claimValid=false (CL003) / INVALID_SPEC diverges to claimValid=true / REVIEW_REQUIRED',
      spec: baseSpec({
        sources: [
          { id: 'primary', name: 'Primary', priority: 1, replaces: 'backup' },
          { id: 'backup', name: 'Backup', priority: 2, replaces: 'primary' },
        ],
      }),
      evidence: { observations: [], events: [] },
      context: atSettle,
    },
    {
      id: 'target-val-contingency-review',
      mutantIds: ['VAL004'],
      category: 'validation-policy',
      description:
        'Contingency policy set to review yields REVIEW_REQUIRED/CONTINGENCY_REVIEW',
      expectedNormativeDivergence:
        'REVIEW_REQUIRED/CONTINGENCY_REVIEW diverges to NO/CONTINGENCY_OUTCOME',
      spec: baseSpec({
        policies: {
          missingData: 'review',
          latePublication: 'acceptUntilDetermination',
          sourceConflict: 'precedence',
          corrections: 'freezeAtDetermination',
          sourceReplacement: 'fallback',
          provisional: 'finalOnly',
          units: 'exact',
          corporateAction: 'review',
          dispute: { processId: 'target-review-v1', description: 'Dispute' },
        },
      }),
      evidence: {
        observations: [makeObs()],
        events: [makeEvt('corporateAction')],
      },
      context: atSettle,
    },
  ];
}

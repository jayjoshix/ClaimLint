import type { ResolutionStatus } from './model.js';

export type CodeSurface =
  'ResolutionResult' | 'TraceStep' | 'Finding' | 'ValidationIssue';

export interface ReasonCodeDescriptor {
  code: ReasonCode;
  category:
    | 'validation'
    | 'timing'
    | 'evidence-integrity'
    | 'contingency'
    | 'publication'
    | 'revision'
    | 'provisional'
    | 'unit'
    | 'missing-data'
    | 'source-conflict'
    | 'evaluation';
  statuses: readonly ResolutionStatus[];
  terminalRelevance: 'terminal' | 'non-terminal' | 'conditional';
  surfaces: readonly CodeSurface[];
  meaning: string;
}

export interface TraceCodeDescriptor {
  code: TraceCode;
  category:
    | 'validation'
    | 'cutoff'
    | 'coalescing'
    | 'filtering'
    | 'source-authority'
    | 'contingency'
    | 'publication'
    | 'revision'
    | 'normalization'
    | 'evaluation';
  meaning: string;
}

export interface FindingCodeDescriptor {
  code: FindingCode;
  surfaces: readonly ('Finding' | 'ValidationIssue')[];
  meaning: string;
}

export const REASON_CODES = {
  SPEC_INVALID: 'SPEC_INVALID',
  INVALID_EVIDENCE: 'INVALID_EVIDENCE',
  INVALID_CONTEXT: 'INVALID_CONTEXT',
  SETTLEMENT_NOT_ELIGIBLE: 'SETTLEMENT_NOT_ELIGIBLE',
  EVIDENCE_INTEGRITY: 'EVIDENCE_INTEGRITY',
  SOURCE_REPLACEMENT_POLICY_MISSING: 'SOURCE_REPLACEMENT_POLICY_MISSING',
  METRIC_DISCONTINUATION_POLICY_MISSING:
    'METRIC_DISCONTINUATION_POLICY_MISSING',
  DEFINITION_DRIFT_POLICY_MISSING: 'DEFINITION_DRIFT_POLICY_MISSING',
  CALENDAR_CHANGE_POLICY_MISSING: 'CALENDAR_CHANGE_POLICY_MISSING',
  CORPORATE_ACTION_POLICY_MISSING: 'CORPORATE_ACTION_POLICY_MISSING',
  CONTINGENCY_POLICY_CONFLICT: 'CONTINGENCY_POLICY_CONFLICT',
  CONTINGENCY_REVIEW: 'CONTINGENCY_REVIEW',
  CONTINGENCY_OUTCOME: 'CONTINGENCY_OUTCOME',
  LATE_PUBLICATION_POLICY_MISSING: 'LATE_PUBLICATION_POLICY_MISSING',
  LATE_PUBLICATION_REVIEW: 'LATE_PUBLICATION_REVIEW',
  CORRECTIONS_POLICY_MISSING: 'CORRECTIONS_POLICY_MISSING',
  CORRECTION_REVIEW: 'CORRECTION_REVIEW',
  PROVISIONAL_REVIEW: 'PROVISIONAL_REVIEW',
  PROVISIONAL_POLICY_MISSING: 'PROVISIONAL_POLICY_MISSING',
  UNIT_POLICY_MISSING: 'UNIT_POLICY_MISSING',
  MISSING_DATA_REVIEW: 'MISSING_DATA_REVIEW',
  MISSING_DATA_OUTCOME: 'MISSING_DATA_OUTCOME',
  MISSING_DATA_POLICY_MISSING: 'MISSING_DATA_POLICY_MISSING',
  SOURCE_CONFLICT_REVIEW: 'SOURCE_CONFLICT_REVIEW',
  SOURCE_CONFLICT_POLICY_MISSING: 'SOURCE_CONFLICT_POLICY_MISSING',
  SAME_SOURCE_CONFLICT: 'SAME_SOURCE_CONFLICT',
  CONDITION_EVALUATED: 'CONDITION_EVALUATED',
} as const;

export type ReasonCode = (typeof REASON_CODES)[keyof typeof REASON_CODES];

export const TRACE_ONLY_CODES = {
  SPEC_ISSUE: 'SPEC_ISSUE',
  EVIDENCE_CUTOFF: 'EVIDENCE_CUTOFF',
  OBSERVATION_ALIAS: 'OBSERVATION_ALIAS',
  UNAVAILABLE_SOURCE_EVIDENCE_REJECTED: 'UNAVAILABLE_SOURCE_EVIDENCE_REJECTED',
  PERIOD_REJECTED: 'PERIOD_REJECTED',
  SOURCE_PRECEDENCE_APPLIED: 'SOURCE_PRECEDENCE_APPLIED',
  CACHED_SOURCE_EVIDENCE_RETAINED: 'CACHED_SOURCE_EVIDENCE_RETAINED',
  INDEPENDENT_SOURCE_REMAINS_AVAILABLE: 'INDEPENDENT_SOURCE_REMAINS_AVAILABLE',
  SOURCE_REPLACEMENT_ACTIVATED: 'SOURCE_REPLACEMENT_ACTIVATED',
  SOURCE_UNAVAILABLE: 'SOURCE_UNAVAILABLE',
  CONTINGENCY_POLICY: 'CONTINGENCY_POLICY',
  PREMATURE_PUBLICATION_REJECTED: 'PREMATURE_PUBLICATION_REJECTED',
  LATE_PUBLICATION_REJECTED: 'LATE_PUBLICATION_REJECTED',
  LATE_PUBLICATION_ACCEPTED: 'LATE_PUBLICATION_ACCEPTED',
  UNIT_REJECTED: 'UNIT_REJECTED',
  REVISION_CHAIN_VALIDATED: 'REVISION_CHAIN_VALIDATED',
  PROVISIONAL_REJECTED: 'PROVISIONAL_REJECTED',
  UNIT_CONVERTED: 'UNIT_CONVERTED',
  VALUE_ROUNDED: 'VALUE_ROUNDED',
  NO_ELIGIBLE_OBSERVATION: 'NO_ELIGIBLE_OBSERVATION',
  SOURCE_SELECTED: 'SOURCE_SELECTED',
  EXACT_COMPARISON: 'EXACT_COMPARISON',
} as const;

export const TRACE_CODES = {
  ...TRACE_ONLY_CODES,
  ...REASON_CODES,
} as const;

export type TraceCode = (typeof TRACE_CODES)[keyof typeof TRACE_CODES];

export const FINDING_CODES = {
  CL001: 'CL001',
  CL002: 'CL002',
  CL003: 'CL003',
  CL004: 'CL004',
  CL005: 'CL005',
  CL006: 'CL006',
  CL007: 'CL007',
  CL008: 'CL008',
  CL009: 'CL009',
  CL010: 'CL010',
  CL011: 'CL011',
  CL012: 'CL012',
  CL013: 'CL013',
} as const;

export type FindingCode = (typeof FINDING_CODES)[keyof typeof FINDING_CODES];

export const REASON_CODE_REGISTRY: readonly ReasonCodeDescriptor[] = [
  {
    code: REASON_CODES.SPEC_INVALID,
    category: 'validation',
    statuses: ['INVALID_SPEC'],
    terminalRelevance: 'non-terminal',
    surfaces: ['ResolutionResult', 'TraceStep'],
    meaning: 'Claim specification failed schema or static domain validation.',
  },
  {
    code: REASON_CODES.INVALID_EVIDENCE,
    category: 'validation',
    statuses: ['UNDEFINED'],
    terminalRelevance: 'non-terminal',
    surfaces: ['ResolutionResult', 'TraceStep'],
    meaning: 'EvidenceSet failed runtime schema validation.',
  },
  {
    code: REASON_CODES.INVALID_CONTEXT,
    category: 'validation',
    statuses: ['UNDEFINED'],
    terminalRelevance: 'non-terminal',
    surfaces: ['ResolutionResult', 'TraceStep'],
    meaning:
      'EvaluationContext failed schema validation or settlementAttemptAt exceeded asOf.',
  },
  {
    code: REASON_CODES.SETTLEMENT_NOT_ELIGIBLE,
    category: 'timing',
    statuses: ['PENDING'],
    terminalRelevance: 'non-terminal',
    surfaces: ['ResolutionResult', 'TraceStep'],
    meaning: 'Evaluation decision instant precedes timing.settlementAt.',
  },
  {
    code: REASON_CODES.EVIDENCE_INTEGRITY,
    category: 'evidence-integrity',
    statuses: ['UNDEFINED'],
    terminalRelevance: 'non-terminal',
    surfaces: ['ResolutionResult', 'TraceStep'],
    meaning:
      'Conflicting records share an ID, availableAt precedes publishedAt/occurredAt, or a relevant revision chain is cyclic, missing its parent, cross-source, unit-incompatible, or backward in time.',
  },
  {
    code: REASON_CODES.SOURCE_REPLACEMENT_POLICY_MISSING,
    category: 'contingency',
    statuses: ['UNDEFINED'],
    terminalRelevance: 'non-terminal',
    surfaces: ['ResolutionResult', 'TraceStep'],
    meaning:
      'An authoritative source outage or replacement event requires fallback rules and policies.sourceReplacement is unset.',
  },
  {
    code: REASON_CODES.METRIC_DISCONTINUATION_POLICY_MISSING,
    category: 'contingency',
    statuses: ['UNDEFINED'],
    terminalRelevance: 'non-terminal',
    surfaces: ['ResolutionResult', 'TraceStep'],
    meaning:
      'An applicable metricDiscontinuation event occurred and policies.metricDiscontinuation is unset.',
  },
  {
    code: REASON_CODES.DEFINITION_DRIFT_POLICY_MISSING,
    category: 'contingency',
    statuses: ['UNDEFINED'],
    terminalRelevance: 'non-terminal',
    surfaces: ['ResolutionResult', 'TraceStep'],
    meaning:
      'An applicable definitionDrift event or mismatched observation definitionId occurred and policies.definitionDrift is unset.',
  },
  {
    code: REASON_CODES.CALENDAR_CHANGE_POLICY_MISSING,
    category: 'contingency',
    statuses: ['UNDEFINED'],
    terminalRelevance: 'non-terminal',
    surfaces: ['ResolutionResult', 'TraceStep'],
    meaning:
      'An applicable calendarChange event occurred and policies.calendarChange is unset.',
  },
  {
    code: REASON_CODES.CORPORATE_ACTION_POLICY_MISSING,
    category: 'contingency',
    statuses: ['UNDEFINED'],
    terminalRelevance: 'non-terminal',
    surfaces: ['ResolutionResult', 'TraceStep'],
    meaning:
      'An applicable corporateAction event occurred and policies.corporateAction is unset.',
  },
  {
    code: REASON_CODES.CONTINGENCY_POLICY_CONFLICT,
    category: 'contingency',
    statuses: ['UNDEFINED'],
    terminalRelevance: 'non-terminal',
    surfaces: ['ResolutionResult', 'TraceStep'],
    meaning:
      'Multiple active contingency routes prescribe conflicting terminal actions (both yes and no).',
  },
  {
    code: REASON_CODES.CONTINGENCY_REVIEW,
    category: 'contingency',
    statuses: ['REVIEW_REQUIRED'],
    terminalRelevance: 'non-terminal',
    surfaces: ['ResolutionResult', 'TraceStep'],
    meaning:
      'At least one active contingency policy routes to the named dispute review process.',
  },
  {
    code: REASON_CODES.CONTINGENCY_OUTCOME,
    category: 'contingency',
    statuses: ['YES', 'NO'],
    terminalRelevance: 'terminal',
    surfaces: ['ResolutionResult', 'TraceStep'],
    meaning:
      'Active contingency policies resolve uniformly to a terminal yes or no determination.',
  },
  {
    code: REASON_CODES.LATE_PUBLICATION_POLICY_MISSING,
    category: 'publication',
    statuses: ['UNDEFINED'],
    terminalRelevance: 'non-terminal',
    surfaces: ['ResolutionResult', 'TraceStep'],
    meaning:
      'An otherwise eligible observation was published after timing.publicationDeadline and policies.latePublication is unset.',
  },
  {
    code: REASON_CODES.LATE_PUBLICATION_REVIEW,
    category: 'publication',
    statuses: ['REVIEW_REQUIRED'],
    terminalRelevance: 'non-terminal',
    surfaces: ['ResolutionResult', 'TraceStep'],
    meaning:
      'An observation was published after timing.publicationDeadline and policies.latePublication is review.',
  },
  {
    code: REASON_CODES.CORRECTIONS_POLICY_MISSING,
    category: 'revision',
    statuses: ['UNDEFINED'],
    terminalRelevance: 'non-terminal',
    surfaces: ['ResolutionResult', 'TraceStep'],
    meaning:
      'A revision observation is present in candidate evidence and policies.corrections is unset.',
  },
  {
    code: REASON_CODES.CORRECTION_REVIEW,
    category: 'revision',
    statuses: ['REVIEW_REQUIRED'],
    terminalRelevance: 'non-terminal',
    surfaces: ['ResolutionResult', 'TraceStep'],
    meaning:
      'Valid revision chains are present and policies.corrections is review.',
  },
  {
    code: REASON_CODES.PROVISIONAL_REVIEW,
    category: 'provisional',
    statuses: ['REVIEW_REQUIRED'],
    terminalRelevance: 'non-terminal',
    surfaces: ['ResolutionResult', 'TraceStep'],
    meaning:
      'A surviving head observation has status provisional and policies.provisional is review.',
  },
  {
    code: REASON_CODES.PROVISIONAL_POLICY_MISSING,
    category: 'provisional',
    statuses: ['UNDEFINED'],
    terminalRelevance: 'non-terminal',
    surfaces: ['ResolutionResult', 'TraceStep'],
    meaning:
      'A surviving head observation has status provisional and policies.provisional is unset.',
  },
  {
    code: REASON_CODES.UNIT_POLICY_MISSING,
    category: 'unit',
    statuses: ['UNDEFINED'],
    terminalRelevance: 'non-terminal',
    surfaces: ['ResolutionResult', 'TraceStep'],
    meaning:
      'A surviving observation uses a different convertible USD scale and policies.units is unset.',
  },
  {
    code: REASON_CODES.MISSING_DATA_REVIEW,
    category: 'missing-data',
    statuses: ['REVIEW_REQUIRED'],
    terminalRelevance: 'non-terminal',
    surfaces: ['ResolutionResult', 'TraceStep'],
    meaning:
      'No eligible observation remains after filtering and policies.missingData is review.',
  },
  {
    code: REASON_CODES.MISSING_DATA_OUTCOME,
    category: 'missing-data',
    statuses: ['YES', 'NO'],
    terminalRelevance: 'terminal',
    surfaces: ['ResolutionResult', 'TraceStep'],
    meaning:
      'No eligible observation remains after filtering and policies.missingData explicitly determines yes or no.',
  },
  {
    code: REASON_CODES.MISSING_DATA_POLICY_MISSING,
    category: 'missing-data',
    statuses: ['UNDEFINED'],
    terminalRelevance: 'non-terminal',
    surfaces: ['ResolutionResult', 'TraceStep'],
    meaning:
      'No eligible observation remains after filtering and policies.missingData is unset.',
  },
  {
    code: REASON_CODES.SOURCE_CONFLICT_REVIEW,
    category: 'source-conflict',
    statuses: ['REVIEW_REQUIRED'],
    terminalRelevance: 'non-terminal',
    surfaces: ['ResolutionResult', 'TraceStep'],
    meaning:
      'Surviving observations disagree after normalization and policies.sourceConflict is review.',
  },
  {
    code: REASON_CODES.SOURCE_CONFLICT_POLICY_MISSING,
    category: 'source-conflict',
    statuses: ['UNDEFINED'],
    terminalRelevance: 'non-terminal',
    surfaces: ['ResolutionResult', 'TraceStep'],
    meaning:
      'Surviving observations disagree after normalization and policies.sourceConflict is unset.',
  },
  {
    code: REASON_CODES.SAME_SOURCE_CONFLICT,
    category: 'source-conflict',
    statuses: ['UNDEFINED'],
    terminalRelevance: 'non-terminal',
    surfaces: ['ResolutionResult', 'TraceStep'],
    meaning:
      'Multiple surviving head observations from the same source disagree after normalization under precedence.',
  },
  {
    code: REASON_CODES.CONDITION_EVALUATED,
    category: 'evaluation',
    statuses: ['YES', 'NO'],
    terminalRelevance: 'terminal',
    surfaces: ['ResolutionResult', 'TraceStep'],
    meaning:
      'An authoritative normalized observation was compared exactly against condition.strike.',
  },
] as const;

export const TRACE_CODE_REGISTRY: readonly TraceCodeDescriptor[] = [
  {
    code: TRACE_ONLY_CODES.SPEC_ISSUE,
    category: 'validation',
    meaning: 'Diagnostic record of one static specification validation issue.',
  },
  {
    code: TRACE_ONLY_CODES.EVIDENCE_CUTOFF,
    category: 'cutoff',
    meaning:
      'Records the computed evidence cutoff instant and correction policy.',
  },
  {
    code: TRACE_ONLY_CODES.OBSERVATION_ALIAS,
    category: 'coalescing',
    meaning:
      'Records that an equivalent observation ID was coalesced into a canonical representative ID.',
  },
  {
    code: TRACE_ONLY_CODES.UNAVAILABLE_SOURCE_EVIDENCE_REJECTED,
    category: 'filtering',
    meaning:
      'Records rejection of an observation first available after a source outage or replacement event.',
  },
  {
    code: TRACE_ONLY_CODES.PERIOD_REJECTED,
    category: 'filtering',
    meaning:
      'Records rejection of an observation whose reportingPeriod does not exactly match the contract.',
  },
  {
    code: TRACE_ONLY_CODES.SOURCE_PRECEDENCE_APPLIED,
    category: 'source-authority',
    meaning:
      'Records selection of a higher-priority source and the excluded lower-priority observation IDs.',
  },
  {
    code: TRACE_ONLY_CODES.CACHED_SOURCE_EVIDENCE_RETAINED,
    category: 'source-authority',
    meaning:
      'Records that eligible evidence already available before a source outage remains usable.',
  },
  {
    code: TRACE_ONLY_CODES.INDEPENDENT_SOURCE_REMAINS_AVAILABLE,
    category: 'source-authority',
    meaning:
      'Records that an independent non-replacement source remains usable despite a peer source outage.',
  },
  {
    code: TRACE_ONLY_CODES.SOURCE_REPLACEMENT_ACTIVATED,
    category: 'contingency',
    meaning:
      'Records activation of a declared replacement source under policies.sourceReplacement = fallback.',
  },
  {
    code: TRACE_ONLY_CODES.SOURCE_UNAVAILABLE,
    category: 'source-authority',
    meaning:
      'Records an outage/replacement event on a source with no fallback replacement rule.',
  },
  {
    code: TRACE_ONLY_CODES.CONTINGENCY_POLICY,
    category: 'contingency',
    meaning:
      'Records evaluation of one contingency route triggered by a world event or definition mismatch.',
  },
  {
    code: TRACE_ONLY_CODES.PREMATURE_PUBLICATION_REJECTED,
    category: 'publication',
    meaning:
      'Records rejection of an observation published before timing.observationEnd.',
  },
  {
    code: TRACE_ONLY_CODES.LATE_PUBLICATION_REJECTED,
    category: 'publication',
    meaning:
      'Records rejection of an observation published after the permitted publication cutoff.',
  },
  {
    code: TRACE_ONLY_CODES.LATE_PUBLICATION_ACCEPTED,
    category: 'publication',
    meaning:
      'Records acceptance of a late publication before timing.determinationAt under acceptUntilDetermination.',
  },
  {
    code: TRACE_ONLY_CODES.UNIT_REJECTED,
    category: 'normalization',
    meaning:
      'Records rejection of an observation with an incompatible or disallowed unit.',
  },
  {
    code: TRACE_ONLY_CODES.REVISION_CHAIN_VALIDATED,
    category: 'revision',
    meaning: 'Records successful validation of a revision ancestry chain.',
  },
  {
    code: TRACE_ONLY_CODES.PROVISIONAL_REJECTED,
    category: 'filtering',
    meaning:
      'Records rejection of a provisional observation under policies.provisional = finalOnly.',
  },
  {
    code: TRACE_ONLY_CODES.UNIT_CONVERTED,
    category: 'normalization',
    meaning:
      'Records exact power-of-ten USD scale conversion to the contract reference unit.',
  },
  {
    code: TRACE_ONLY_CODES.VALUE_ROUNDED,
    category: 'normalization',
    meaning:
      'Records deterministic decimal rounding applied to an observation value.',
  },
  {
    code: TRACE_ONLY_CODES.NO_ELIGIBLE_OBSERVATION,
    category: 'evaluation',
    meaning:
      'Records that no observation survived eligibility, unit, and revision filtering.',
  },
  {
    code: TRACE_ONLY_CODES.SOURCE_SELECTED,
    category: 'source-authority',
    meaning:
      'Records the authoritative source and observation ID selected for condition comparison.',
  },
  {
    code: TRACE_ONLY_CODES.EXACT_COMPARISON,
    category: 'evaluation',
    meaning:
      'Records the exact decimal comparison between normalized value and strike.',
  },
] as const;

export const FINDING_CODE_REGISTRY: readonly FindingCodeDescriptor[] = [
  {
    code: FINDING_CODES.CL001,
    surfaces: ['ValidationIssue', 'Finding'],
    meaning: 'Schema or supported binary-payout violation.',
  },
  {
    code: FINDING_CODES.CL002,
    surfaces: ['ValidationIssue', 'Finding'],
    meaning:
      'Source identity, priority, or replacement configuration violation.',
  },
  {
    code: FINDING_CODES.CL003,
    surfaces: ['ValidationIssue', 'Finding'],
    meaning: 'Timing, fallback-cycle, or policy relationship violation.',
  },
  {
    code: FINDING_CODES.CL004,
    surfaces: ['Finding'],
    meaning: 'Mature missing-data/totality counterexample.',
  },
  {
    code: FINDING_CODES.CL005,
    surfaces: ['Finding'],
    meaning: 'Source conflict or replacement ambiguity.',
  },
  {
    code: FINDING_CODES.CL006,
    surfaces: ['Finding'],
    meaning: 'Correction/revision ambiguity.',
  },
  {
    code: FINDING_CODES.CL007,
    surfaces: ['Finding'],
    meaning: 'Undefined late-publication behavior.',
  },
  {
    code: FINDING_CODES.CL008,
    surfaces: ['Finding'],
    meaning: 'Undefined structural-event behavior.',
  },
  {
    code: FINDING_CODES.CL009,
    surfaces: ['Finding'],
    meaning: 'Undefined unit behavior.',
  },
  {
    code: FINDING_CODES.CL010,
    surfaces: ['Finding'],
    meaning: 'Undefined provisional-data behavior.',
  },
  {
    code: FINDING_CODES.CL011,
    surfaces: ['Finding'],
    meaning: 'Finality relation violation.',
  },
  {
    code: FINDING_CODES.CL012,
    surfaces: ['Finding'],
    meaning: 'Another tested invariant violation.',
  },
  {
    code: FINDING_CODES.CL013,
    surfaces: ['Finding'],
    meaning: 'Inconclusive property execution.',
  },
] as const;

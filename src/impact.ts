import { Temporal } from '@js-temporal/polyfill';
import { canonicalJson, digest, lexical } from './canonical.js';
import {
  compareDecimal,
  isDecimal,
  roundDecimal,
  shiftDecimal,
} from './decimal.js';
import { USD_POWERS } from './evidence.js';
import {
  canonicalResolutionResult,
  digestClaimSpec,
  digestResolutionResult,
  type SemanticResolution,
} from './identity.js';
import {
  EvaluationContextSchema,
  EvidenceSetSchema,
  SCHEMA_VERSION,
  type ClaimSpecV1,
  type EvaluationContext,
  type EvidenceObservation,
  type EvidenceSet,
  type ResolutionResult,
  type Unit,
  type WorldEvent,
} from './model.js';
import {
  validateProvenanceManifest,
  type ProvenanceBinding,
  type ProvenanceIssue,
  type ProvenanceManifestV1,
} from './provenance.js';
import { resolve } from './resolver.js';
import { admissibleBoundaryValue } from './scenarios.js';
import { addSeconds, compareTime } from './time.js';
import { validateClaim } from './validation.js';

export const IMPACT_FORMAT_VERSION = '1.0' as const;
export const DEFAULT_IMPACT_SEED = 20261128;
export const DEFAULT_IMPACT_RUNS = 400;
export const DEFAULT_DEEP_IMPACT_RUNS = 2500;
export const DEFAULT_STATEFUL_RUNS = 80;
export const DEFAULT_EXTENDED_STATEFUL_RUNS = 240;
export const DEFAULT_DEEP_STATEFUL_RUNS = 400;

export const IMPACT_CLASSES = [
  'OUTCOME_FLIP',
  'TERMINALITY_CHANGE',
  'PAYOUT_CHANGE',
  'STATUS_CHANGE',
  'REVIEW_ROUTING_CHANGE',
  'FINALITY_CHANGE',
  'AUTHORITY_CHANGE',
  'EVIDENCE_SELECTION_CHANGE',
  'POLICY_STATE_CHANGE',
  'REASON_CHANGE',
] as const;
export type ImpactClass = (typeof IMPACT_CLASSES)[number];

export type StructuralDeltaCategory =
  | 'ENTITY_CHANGE'
  | 'METRIC_CHANGE'
  | 'DEFINITION_CHANGE'
  | 'UNIT_CHANGE'
  | 'REPORTING_PERIOD_CHANGE'
  | 'COMPARATOR_CHANGE'
  | 'STRIKE_CHANGE'
  | 'SOURCE_MEMBERSHIP_CHANGE'
  | 'SOURCE_PRIORITY_CHANGE'
  | 'SOURCE_REPLACEMENT_CHANGE'
  | 'TIMING_CHANGE'
  | 'MISSING_DATA_POLICY_CHANGE'
  | 'LATE_PUBLICATION_POLICY_CHANGE'
  | 'SOURCE_CONFLICT_POLICY_CHANGE'
  | 'CORRECTION_POLICY_CHANGE'
  | 'SOURCE_REPLACEMENT_POLICY_CHANGE'
  | 'CONTINGENCY_POLICY_CHANGE'
  | 'PROVISIONAL_POLICY_CHANGE'
  | 'UNIT_POLICY_CHANGE'
  | 'ROUNDING_CHANGE'
  | 'DISPUTE_POLICY_CHANGE'
  | 'PAYOUT_CHANGE';

export interface StructuralDeltaEntry {
  id: string;
  category: StructuralDeltaCategory;
  path: string;
  oldPath?: string;
  newPath?: string;
  oldValue: unknown;
  newValue: unknown;
  sourceId?: string;
}

export interface CosmeticChangeEntry {
  path: string;
  oldValue: unknown;
  newValue: unknown;
}

export interface ComparisonUniverse {
  entities: string[];
  metrics: string[];
  definitions: string[];
  reportingPeriods: ClaimSpecV1['reference']['reportingPeriod'][];
  units: Unit[];
  strikes: string[];
  roundingTieValues: Array<{ value: string; unit: Unit }>;
  sources: Array<{ id: string; replaces?: string }>;
  criticalInstants: string[];
  timePoints: string[];
}

export interface ImpactCommandStep {
  step: number;
  kind:
    | 'publishObservation'
    | 'reviseObservation'
    | 'publishLateObservation'
    | 'injectOutage'
    | 'injectReplacement'
    | 'injectStructuralEvent'
    | 'setEvaluationContext';
  summary: string;
  sourceId?: string;
  observationId?: string;
  eventId?: string;
  revises?: string;
  value?: string;
  unit?: Unit;
  status?: 'provisional' | 'final';
  publishedAt?: string;
  availableAt?: string;
  occurredAt?: string;
  asOf?: string;
  settlementAttemptAt?: string;
}

export interface SharedHistory {
  evidence: EvidenceSet;
  context: EvaluationContext;
  commands?: ImpactCommandStep[];
}

export interface ShrinkStats {
  initialObservations: number;
  shrunkObservations: number;
  initialEvents: number;
  shrunkEvents: number;
  initialCommands: number;
  shrunkCommands: number;
  reductionSteps: number;
  minimality: '1-minimal-under-configured-shrink-passes';
}

export interface DeltaRelevanceReport {
  relevantForThisWitness: StructuralDeltaEntry[];
  irrelevantForThisWitness: StructuralDeltaEntry[];
  undetermined: StructuralDeltaEntry[];
  note: string;
}

export interface ReferenceVerificationRecord {
  verified: boolean;
  mode: 'typescript-only' | 'python-reference-confirmed';
  pythonEngineVersion?: string;
  tsMatchesPythonOld?: boolean;
  tsMatchesPythonNew?: boolean;
  failures?: string[];
}

export interface ProvenanceDocumentSummary {
  id: string;
  title: string;
  version?: string;
  verificationMode: ProvenanceManifestV1['documents'][number]['verificationMode'];
  localPath?: string;
  sourceUri?: string;
  contentDigest?: string;
}

export interface ProvenanceBindingDetail {
  binding: ProvenanceBinding;
  document?: ProvenanceDocumentSummary;
}

export interface ProvenanceBindingPair {
  claimPath: string;
  oldPath?: string;
  newPath?: string;
  category: StructuralDeltaCategory;
  associatedOldBindings: ProvenanceBinding[];
  associatedNewBindings: ProvenanceBinding[];
  associatedSourceBindings: {
    old: ProvenanceBindingDetail[];
    new: ProvenanceBindingDetail[];
  };
}

export interface ProvenanceComparisonSummary {
  provided: boolean;
  provenanceChanged: boolean;
  relation?:
    | 'IDENTICAL'
    | 'SAME_SPEC_DIFFERENT_PROVENANCE'
    | 'DIFFERENT_SPEC_SAME_SOURCE'
    | 'DIFFERENT_SPEC_CHANGED_BINDINGS';
  oldManifestDigest?: string;
  newManifestDigest?: string;
  sourceDocumentsChanged: boolean;
  sourceBindingsChanged: boolean;
  note: string;
}

export interface ImpactWitnessV1 {
  formatVersion: typeof IMPACT_FORMAT_VERSION;
  oldSpecDigest: string;
  newSpecDigest: string;
  seed: number;
  searchProfile: 'default' | 'deep';
  searchMode: 'directed-snapshot' | 'snapshot' | 'stateful';
  structuralDelta: StructuralDeltaEntry[];
  history: SharedHistory;
  oldResult: SemanticResolution;
  newResult: SemanticResolution;
  primaryImpact: ImpactClass;
  impactClasses: ImpactClass[];
  shrink: ShrinkStats;
  deltaReduction: DeltaRelevanceReport;
  provenanceAttribution?: ProvenanceBindingPair[];
  referenceVerification: ReferenceVerificationRecord;
}

export type ImpactAnalysisStatus =
  | 'DIFFERENCE_FOUND'
  | 'NO_SEMANTIC_SPEC_CHANGE'
  | 'NO_DIFFERENCE_FOUND_IN_SEARCH'
  | 'INVALID_COMPARISON'
  | 'UNSUPPORTED_COMPARISON';

export interface ImpactCoverageStats {
  directedSnapshotProbes: number;
  generatedSnapshotRuns: number;
  statefulRuns: number;
  statefulCheckpointsEvaluated: number;
  exercisedCategories: string[];
}

export interface ImpactAnalysisReport {
  formatVersion: typeof IMPACT_FORMAT_VERSION;
  status: ImpactAnalysisStatus;
  oldSpecDigest?: string;
  newSpecDigest?: string;
  identicalCanonicalSpec: boolean;
  identicalSemanticProjection: boolean;
  seed: number;
  searchProfile: 'default' | 'deep';
  runsRequested: number;
  statefulRunsRequested: number;
  issues?: Array<{
    side: 'old' | 'new' | 'options' | 'provenance';
    code: string;
    path: string;
    message: string;
  }>;
  structuralDelta: StructuralDeltaEntry[];
  cosmeticChanges: CosmeticChangeEntry[];
  provenanceSummary: ProvenanceComparisonSummary;
  coverage: ImpactCoverageStats;
  witness?: ImpactWitnessV1;
  disclaimer: string;
}

export interface AnalyzeImpactOptions {
  seed?: number;
  runs?: number;
  statefulRuns?: number;
  stateful?: boolean;
  deep?: boolean;
  oldProvenance?: unknown;
  newProvenance?: unknown;
  rootDir?: string;
}

export interface ReplayWitnessResult {
  valid: boolean;
  status:
    'REPLAY_CONFIRMED' | 'REPLAY_MISMATCH' | 'INVALID_WITNESS' | 'INVALID_SPEC';
  oldSpecDigest?: string;
  newSpecDigest?: string;
  replayedOldResult?: SemanticResolution;
  replayedNewResult?: SemanticResolution;
  primaryImpact?: ImpactClass;
  impactClasses?: ImpactClass[];
  failures: string[];
}

class SeededRng {
  private state: number;

  constructor(seed: number) {
    this.state = seed | 0 || 1;
  }

  next(): number {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  bool(prob = 0.5): boolean {
    return this.next() < prob;
  }

  pick<T>(items: readonly T[]): T {
    return items[this.int(0, items.length - 1)]!;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function safeAddSeconds(iso: string, seconds: number): string | undefined {
  try {
    return addSeconds(iso, seconds);
  } catch {
    return undefined;
  }
}

function safeAddNanoseconds(iso: string, nanos: number): string | undefined {
  try {
    return Temporal.Instant.from(iso).add({ nanoseconds: nanos }).toString();
  } catch {
    return undefined;
  }
}

/**
 * Project a validated ClaimSpecV1 strictly onto fields consulted by resolver.ts.
 * Strips id, title, description, provenance, entityName, metricName, metricDefinition,
 * source names/references, and dispute descriptions/references while retaining reportingPeriod.calendar
 * (compared directly by resolver.ts against EvidenceObservation.reportingPeriod).
 */
export function canonicalSemanticProjection(spec: ClaimSpecV1) {
  const dispute = spec.policies.dispute
    ? { processId: spec.policies.dispute.processId }
    : undefined;
  return {
    schemaVersion: spec.schemaVersion,
    reference: {
      entityId: spec.reference.entityId,
      metricId: spec.reference.metricId,
      definitionId: spec.reference.definitionId,
      unit: spec.reference.unit,
      reportingPeriod: spec.reference.reportingPeriod,
    },
    condition: spec.condition,
    sources: [...spec.sources]
      .sort((a, b) => a.priority - b.priority || lexical(a.id, b.id))
      .map((s) => ({
        id: s.id,
        priority: s.priority,
        ...(s.replaces !== undefined ? { replaces: s.replaces } : {}),
      })),
    timing: spec.timing,
    policies: {
      ...(spec.policies.missingData !== undefined
        ? { missingData: spec.policies.missingData }
        : {}),
      ...(spec.policies.latePublication !== undefined
        ? { latePublication: spec.policies.latePublication }
        : {}),
      ...(spec.policies.sourceConflict !== undefined
        ? { sourceConflict: spec.policies.sourceConflict }
        : {}),
      ...(spec.policies.corrections !== undefined
        ? { corrections: spec.policies.corrections }
        : {}),
      ...(spec.policies.sourceReplacement !== undefined
        ? { sourceReplacement: spec.policies.sourceReplacement }
        : {}),
      ...(spec.policies.metricDiscontinuation !== undefined
        ? { metricDiscontinuation: spec.policies.metricDiscontinuation }
        : {}),
      ...(spec.policies.definitionDrift !== undefined
        ? { definitionDrift: spec.policies.definitionDrift }
        : {}),
      ...(spec.policies.calendarChange !== undefined
        ? { calendarChange: spec.policies.calendarChange }
        : {}),
      ...(spec.policies.corporateAction !== undefined
        ? { corporateAction: spec.policies.corporateAction }
        : {}),
      ...(spec.policies.provisional !== undefined
        ? { provisional: spec.policies.provisional }
        : {}),
      ...(spec.policies.units !== undefined
        ? { units: spec.policies.units }
        : {}),
      ...(spec.policies.rounding !== undefined
        ? { rounding: spec.policies.rounding }
        : {}),
      ...(dispute !== undefined ? { dispute } : {}),
    },
    payout: spec.payout,
  };
}

export function digestSemanticProjection(spec: ClaimSpecV1): string {
  return digest(canonicalSemanticProjection(spec));
}

export function hasGenericIntegrityDefect(history: SharedHistory): boolean {
  if (
    !EvidenceSetSchema.safeParse(history.evidence).success ||
    !EvaluationContextSchema.safeParse(history.context).success
  ) {
    return true;
  }
  if (
    history.context.settlementAttemptAt &&
    compareTime(history.context.settlementAttemptAt, history.context.asOf) > 0
  ) {
    return true;
  }
  const seen = new Map<string, string>();
  for (const item of [
    ...history.evidence.observations,
    ...history.evidence.events,
  ].sort((a, b) => lexical(a.id, b.id))) {
    const encoded = canonicalJson(item);
    if (seen.has(item.id) && seen.get(item.id) !== encoded) {
      return true;
    }
    if (
      'publishedAt' in item &&
      compareTime(item.availableAt, item.publishedAt) < 0
    ) {
      return true;
    }
    if (
      'occurredAt' in item &&
      compareTime(item.availableAt, item.occurredAt) < 0
    ) {
      return true;
    }
    seen.set(item.id, encoded);
  }
  const obsById = new Map(
    history.evidence.observations.map((o) => [o.id, o] as const),
  );
  for (const obs of history.evidence.observations) {
    const visited = new Set<string>([obs.id]);
    let curr = obs;
    while (curr.revises !== undefined) {
      const parent = obsById.get(curr.revises);
      if (
        !parent ||
        visited.has(parent.id) ||
        parent.sourceId !== curr.sourceId ||
        compareTime(parent.publishedAt, curr.publishedAt) > 0 ||
        compareTime(parent.availableAt, curr.availableAt) > 0
      ) {
        return true;
      }
      visited.add(parent.id);
      curr = parent;
    }
  }
  return false;
}

function halfTieValuesAroundStrike(
  strike: string,
  rounding: ClaimSpecV1['policies']['rounding'] | undefined,
): string[] {
  if (!rounding) return [];
  const places = rounding.decimalPlaces;
  const stepText = places === 0 ? '0.5' : `0.${'0'.repeat(places)}5`;
  const candidates = new Set<string>();
  const [whole = '0', frac = ''] = strike.startsWith('-')
    ? strike.slice(1).split('.')
    : strike.split('.');
  const scale = Math.max(frac.length, places + 1);
  const strikeCoeff =
    (strike.startsWith('-') ? -1n : 1n) *
    BigInt((whole + frac).padEnd(whole.length + scale, '0'));
  const halfStep = 5n * 10n ** BigInt(scale - places - 1);
  for (const rawCoeff of [
    strikeCoeff - halfStep,
    strikeCoeff + halfStep,
    halfStep,
  ]) {
    const neg = rawCoeff < 0n;
    const digits = (neg ? -rawCoeff : rawCoeff)
      .toString()
      .padStart(scale + 1, '0');
    const rendered =
      scale === 0
        ? digits
        : `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
    const norm = rendered.includes('.')
      ? rendered.replace(/0+$/, '').replace(/\.$/, '')
      : rendered;
    const signed = neg && rawCoeff !== 0n ? `-${norm}` : norm;
    if (
      isDecimal(signed) &&
      roundDecimal(signed, places, rounding.mode) !== signed
    ) {
      candidates.add(signed);
    }
  }
  if (isDecimal(stepText)) candidates.add(stepText);
  return [...candidates].sort(lexical);
}

export function computeStructuralDelta(
  oldSpec: ClaimSpecV1,
  newSpec: ClaimSpecV1,
): {
  structuralDelta: StructuralDeltaEntry[];
  cosmeticChanges: CosmeticChangeEntry[];
} {
  const deltas: StructuralDeltaEntry[] = [];
  const cosmetics: CosmeticChangeEntry[] = [];

  const checkField = (
    id: string,
    category: StructuralDeltaCategory,
    path: string,
    oldValue: unknown,
    newValue: unknown,
    extra?: { oldPath?: string; newPath?: string; sourceId?: string },
  ) => {
    if (canonicalJson(oldValue) === canonicalJson(newValue)) return;
    deltas.push({
      id,
      category,
      path,
      oldPath: extra?.oldPath ?? path,
      newPath: extra?.newPath ?? path,
      oldValue: oldValue ?? null,
      newValue: newValue ?? null,
      ...(extra?.sourceId !== undefined ? { sourceId: extra.sourceId } : {}),
    });
  };

  const checkCosmetic = (
    path: string,
    oldValue: unknown,
    newValue: unknown,
  ) => {
    if (canonicalJson(oldValue) !== canonicalJson(newValue)) {
      cosmetics.push({
        path,
        oldValue: oldValue ?? null,
        newValue: newValue ?? null,
      });
    }
  };

  checkCosmetic('/id', oldSpec.id, newSpec.id);
  checkCosmetic('/title', oldSpec.title, newSpec.title);
  checkCosmetic('/description', oldSpec.description, newSpec.description);
  checkCosmetic('/provenance', oldSpec.provenance, newSpec.provenance);
  checkCosmetic(
    '/reference/entityName',
    oldSpec.reference.entityName,
    newSpec.reference.entityName,
  );
  checkCosmetic(
    '/reference/metricName',
    oldSpec.reference.metricName,
    newSpec.reference.metricName,
  );
  checkCosmetic(
    '/reference/metricDefinition',
    oldSpec.reference.metricDefinition,
    newSpec.reference.metricDefinition,
  );
  checkField(
    'period-calendar',
    'REPORTING_PERIOD_CHANGE',
    '/reference/reportingPeriod/calendar',
    oldSpec.reference.reportingPeriod.calendar,
    newSpec.reference.reportingPeriod.calendar,
  );

  checkField(
    'ref-entityId',
    'ENTITY_CHANGE',
    '/reference/entityId',
    oldSpec.reference.entityId,
    newSpec.reference.entityId,
  );
  checkField(
    'ref-metricId',
    'METRIC_CHANGE',
    '/reference/metricId',
    oldSpec.reference.metricId,
    newSpec.reference.metricId,
  );
  checkField(
    'ref-definitionId',
    'DEFINITION_CHANGE',
    '/reference/definitionId',
    oldSpec.reference.definitionId,
    newSpec.reference.definitionId,
  );
  checkField(
    'ref-unit',
    'UNIT_CHANGE',
    '/reference/unit',
    oldSpec.reference.unit,
    newSpec.reference.unit,
  );
  checkField(
    'period-id',
    'REPORTING_PERIOD_CHANGE',
    '/reference/reportingPeriod/id',
    oldSpec.reference.reportingPeriod.id,
    newSpec.reference.reportingPeriod.id,
  );
  checkField(
    'period-start',
    'REPORTING_PERIOD_CHANGE',
    '/reference/reportingPeriod/start',
    oldSpec.reference.reportingPeriod.start,
    newSpec.reference.reportingPeriod.start,
  );
  checkField(
    'period-end',
    'REPORTING_PERIOD_CHANGE',
    '/reference/reportingPeriod/end',
    oldSpec.reference.reportingPeriod.end,
    newSpec.reference.reportingPeriod.end,
  );

  checkField(
    'cond-comparator',
    'COMPARATOR_CHANGE',
    '/condition/comparator',
    oldSpec.condition.comparator,
    newSpec.condition.comparator,
  );
  checkField(
    'cond-strike',
    'STRIKE_CHANGE',
    '/condition/strike',
    oldSpec.condition.strike,
    newSpec.condition.strike,
  );

  const oldSrcById = new Map(
    oldSpec.sources.map((src, idx) => [src.id, { src, idx }]),
  );
  const newSrcById = new Map(
    newSpec.sources.map((src, idx) => [src.id, { src, idx }]),
  );
  const allSourceIds = [
    ...new Set([...oldSrcById.keys(), ...newSrcById.keys()]),
  ].sort(lexical);

  for (const sourceId of allSourceIds) {
    const oldEntry = oldSrcById.get(sourceId);
    const newEntry = newSrcById.get(sourceId);
    if (!oldEntry && newEntry) {
      deltas.push({
        id: `source-added-${sourceId}`,
        category: 'SOURCE_MEMBERSHIP_CHANGE',
        path: `/sources/${newEntry.idx}`,
        newPath: `/sources/${newEntry.idx}`,
        oldValue: null,
        newValue: {
          id: newEntry.src.id,
          priority: newEntry.src.priority,
          ...(newEntry.src.replaces !== undefined
            ? { replaces: newEntry.src.replaces }
            : {}),
        },
        sourceId,
      });
      continue;
    }
    if (oldEntry && !newEntry) {
      deltas.push({
        id: `source-removed-${sourceId}`,
        category: 'SOURCE_MEMBERSHIP_CHANGE',
        path: `/sources/${oldEntry.idx}`,
        oldPath: `/sources/${oldEntry.idx}`,
        oldValue: {
          id: oldEntry.src.id,
          priority: oldEntry.src.priority,
          ...(oldEntry.src.replaces !== undefined
            ? { replaces: oldEntry.src.replaces }
            : {}),
        },
        newValue: null,
        sourceId,
      });
      continue;
    }
    if (oldEntry && newEntry) {
      checkCosmetic(
        `/sources/${newEntry.idx}/name`,
        oldEntry.src.name,
        newEntry.src.name,
      );
      checkCosmetic(
        `/sources/${newEntry.idx}/reference`,
        oldEntry.src.reference,
        newEntry.src.reference,
      );
      checkField(
        `source-priority-${sourceId}`,
        'SOURCE_PRIORITY_CHANGE',
        `/sources/${newEntry.idx}/priority`,
        oldEntry.src.priority,
        newEntry.src.priority,
        {
          oldPath: `/sources/${oldEntry.idx}/priority`,
          newPath: `/sources/${newEntry.idx}/priority`,
          sourceId,
        },
      );
      checkField(
        `source-replaces-${sourceId}`,
        'SOURCE_REPLACEMENT_CHANGE',
        `/sources/${newEntry.idx}/replaces`,
        oldEntry.src.replaces,
        newEntry.src.replaces,
        {
          oldPath: `/sources/${oldEntry.idx}/replaces`,
          newPath: `/sources/${newEntry.idx}/replaces`,
          sourceId,
        },
      );
    }
  }

  for (const key of [
    'observationStart',
    'observationEnd',
    'publicationDeadline',
    'determinationAt',
    'settlementAt',
  ] as const) {
    checkField(
      `timing-${key}`,
      'TIMING_CHANGE',
      `/timing/${key}`,
      oldSpec.timing[key],
      newSpec.timing[key],
    );
  }

  const policyMap: ReadonlyArray<
    [keyof ClaimSpecV1['policies'], string, StructuralDeltaCategory]
  > = [
    ['missingData', '/policies/missingData', 'MISSING_DATA_POLICY_CHANGE'],
    [
      'latePublication',
      '/policies/latePublication',
      'LATE_PUBLICATION_POLICY_CHANGE',
    ],
    [
      'sourceConflict',
      '/policies/sourceConflict',
      'SOURCE_CONFLICT_POLICY_CHANGE',
    ],
    ['corrections', '/policies/corrections', 'CORRECTION_POLICY_CHANGE'],
    [
      'sourceReplacement',
      '/policies/sourceReplacement',
      'SOURCE_REPLACEMENT_POLICY_CHANGE',
    ],
    [
      'metricDiscontinuation',
      '/policies/metricDiscontinuation',
      'CONTINGENCY_POLICY_CHANGE',
    ],
    [
      'definitionDrift',
      '/policies/definitionDrift',
      'CONTINGENCY_POLICY_CHANGE',
    ],
    ['calendarChange', '/policies/calendarChange', 'CONTINGENCY_POLICY_CHANGE'],
    [
      'corporateAction',
      '/policies/corporateAction',
      'CONTINGENCY_POLICY_CHANGE',
    ],
    ['provisional', '/policies/provisional', 'PROVISIONAL_POLICY_CHANGE'],
    ['units', '/policies/units', 'UNIT_POLICY_CHANGE'],
    ['rounding', '/policies/rounding', 'ROUNDING_CHANGE'],
  ];

  for (const [key, path, category] of policyMap) {
    checkField(
      `policy-${key}`,
      category,
      path,
      oldSpec.policies[key],
      newSpec.policies[key],
    );
  }

  checkField(
    'policy-dispute-processId',
    'DISPUTE_POLICY_CHANGE',
    '/policies/dispute/processId',
    oldSpec.policies.dispute?.processId,
    newSpec.policies.dispute?.processId,
  );
  checkCosmetic(
    '/policies/dispute/description',
    oldSpec.policies.dispute?.description,
    newSpec.policies.dispute?.description,
  );
  checkCosmetic(
    '/policies/dispute/reference',
    oldSpec.policies.dispute?.reference,
    newSpec.policies.dispute?.reference,
  );

  checkField(
    'payout-currency',
    'PAYOUT_CHANGE',
    '/payout/currency',
    oldSpec.payout.currency,
    newSpec.payout.currency,
  );
  checkField(
    'payout-yes',
    'PAYOUT_CHANGE',
    '/payout/yes',
    oldSpec.payout.yes,
    newSpec.payout.yes,
  );
  checkField(
    'payout-no',
    'PAYOUT_CHANGE',
    '/payout/no',
    oldSpec.payout.no,
    newSpec.payout.no,
  );

  deltas.sort((a, b) => lexical(a.path, b.path) || lexical(a.id, b.id));
  cosmetics.sort((a, b) => lexical(a.path, b.path));
  return { structuralDelta: deltas, cosmeticChanges: cosmetics };
}

export function buildComparisonUniverse(
  oldSpec: ClaimSpecV1,
  newSpec: ClaimSpecV1,
): ComparisonUniverse {
  const entities = [
    ...new Set([oldSpec.reference.entityId, newSpec.reference.entityId]),
  ].sort(lexical);
  const metrics = [
    ...new Set([oldSpec.reference.metricId, newSpec.reference.metricId]),
  ].sort(lexical);
  const definitions = [
    ...new Set([
      oldSpec.reference.definitionId,
      newSpec.reference.definitionId,
    ]),
  ].sort(lexical);

  const periodMap = new Map<
    string,
    ClaimSpecV1['reference']['reportingPeriod']
  >();
  for (const period of [
    oldSpec.reference.reportingPeriod,
    newSpec.reference.reportingPeriod,
  ]) {
    periodMap.set(canonicalJson(period), period);
  }
  const reportingPeriods = [...periodMap.entries()]
    .sort(([a], [b]) => lexical(a, b))
    .map(([, period]) => period);

  const units = [
    ...new Set<Unit>([
      oldSpec.reference.unit,
      newSpec.reference.unit,
      'USD',
      'USD_million',
      'USD_billion',
      'count',
      'percent',
    ]),
  ];

  const strikesSet = new Set<string>([
    oldSpec.condition.strike,
    newSpec.condition.strike,
    admissibleBoundaryValue(oldSpec.condition.strike, -1),
    admissibleBoundaryValue(oldSpec.condition.strike, 1),
    admissibleBoundaryValue(newSpec.condition.strike, -1),
    admissibleBoundaryValue(newSpec.condition.strike, 1),
  ]);
  const strikes = [...strikesSet]
    .filter(isDecimal)
    .sort((a, b) => compareDecimal(a, b));

  const roundingTieValues: Array<{ value: string; unit: Unit }> = [];
  for (const val of halfTieValuesAroundStrike(
    oldSpec.condition.strike,
    oldSpec.policies.rounding,
  )) {
    roundingTieValues.push({ value: val, unit: oldSpec.reference.unit });
  }
  for (const val of halfTieValuesAroundStrike(
    newSpec.condition.strike,
    newSpec.policies.rounding,
  )) {
    roundingTieValues.push({ value: val, unit: newSpec.reference.unit });
  }

  const sourceMap = new Map<string, { id: string; replaces?: string }>();
  for (const spec of [oldSpec, newSpec]) {
    for (const s of [...spec.sources].sort(
      (a, b) => a.priority - b.priority || lexical(a.id, b.id),
    )) {
      const existing = sourceMap.get(s.id);
      if (!existing) {
        sourceMap.set(s.id, {
          id: s.id,
          ...(s.replaces !== undefined ? { replaces: s.replaces } : {}),
        });
      } else if (!existing.replaces && s.replaces) {
        existing.replaces = s.replaces;
      }
    }
  }
  const sources = [...sourceMap.values()];

  const criticalSet = new Set<string>([
    oldSpec.timing.observationStart,
    oldSpec.timing.observationEnd,
    oldSpec.timing.publicationDeadline,
    oldSpec.timing.determinationAt,
    oldSpec.timing.settlementAt,
    newSpec.timing.observationStart,
    newSpec.timing.observationEnd,
    newSpec.timing.publicationDeadline,
    newSpec.timing.determinationAt,
    newSpec.timing.settlementAt,
  ]);
  const criticalInstants = [...criticalSet].sort(compareTime);

  const timePointSet = new Set<string>(criticalInstants);
  for (const instantIso of criticalInstants) {
    for (const candidate of [
      safeAddSeconds(instantIso, -1),
      safeAddSeconds(instantIso, 1),
      safeAddNanoseconds(instantIso, -1),
      safeAddNanoseconds(instantIso, 1),
    ]) {
      if (candidate !== undefined) timePointSet.add(candidate);
    }
  }
  const timePoints = [...timePointSet].sort(compareTime);

  return {
    entities,
    metrics,
    definitions,
    reportingPeriods,
    units,
    strikes,
    roundingTieValues,
    sources,
    criticalInstants,
    timePoints,
  };
}

export function classifyImpact(
  oldSem: SemanticResolution,
  newSem: SemanticResolution,
  history: SharedHistory,
  oldSpec?: ClaimSpecV1,
  newSpec?: ClaimSpecV1,
): { primaryImpact: ImpactClass; impactClasses: ImpactClass[] } {
  const classes: ImpactClass[] = [];

  if (
    (oldSem.status === 'YES' && newSem.status === 'NO') ||
    (oldSem.status === 'NO' && newSem.status === 'YES')
  ) {
    classes.push('OUTCOME_FLIP');
  }
  if (oldSem.terminal !== newSem.terminal) {
    classes.push('TERMINALITY_CHANGE');
  }
  if (canonicalJson(oldSem.payout) !== canonicalJson(newSem.payout)) {
    classes.push('PAYOUT_CHANGE');
  }
  if (oldSem.status !== newSem.status) {
    classes.push('STATUS_CHANGE');
  }
  const reasonDiffers =
    canonicalJson(oldSem.reasonCodes) !== canonicalJson(newSem.reasonCodes);
  if (
    oldSem.reviewProcessId !== newSem.reviewProcessId ||
    ((oldSem.status === 'REVIEW_REQUIRED' ||
      newSem.status === 'REVIEW_REQUIRED') &&
      (oldSem.status !== newSem.status || reasonDiffers))
  ) {
    classes.push('REVIEW_ROUTING_CHANGE');
  }

  const finalityReasons = new Set([
    'LATE_PUBLICATION_POLICY_MISSING',
    'LATE_PUBLICATION_REVIEW',
    'CORRECTIONS_POLICY_MISSING',
    'CORRECTION_REVIEW',
    'SETTLEMENT_NOT_ELIGIBLE',
  ]);
  const allReasons = [...oldSem.reasonCodes, ...newSem.reasonCodes];
  const minDeadline =
    oldSpec && newSpec
      ? compareTime(
          oldSpec.timing.publicationDeadline,
          newSpec.timing.publicationDeadline,
        ) <= 0
        ? oldSpec.timing.publicationDeadline
        : newSpec.timing.publicationDeadline
      : undefined;
  const minDet =
    oldSpec && newSpec
      ? compareTime(
          oldSpec.timing.determinationAt,
          newSpec.timing.determinationAt,
        ) <= 0
        ? oldSpec.timing.determinationAt
        : newSpec.timing.determinationAt
      : undefined;
  const hasFinalityTimingArtifact =
    history.context.settlementAttemptAt !== undefined ||
    history.evidence.observations.some(
      (obs) =>
        obs.revises !== undefined ||
        (minDeadline !== undefined &&
          compareTime(obs.publishedAt, minDeadline) > 0) ||
        (minDet !== undefined && compareTime(obs.availableAt, minDet) > 0),
    );
  const evidenceDiffers =
    canonicalJson(oldSem.evidenceUsed) !== canonicalJson(newSem.evidenceUsed);
  if (
    allReasons.some((code) => finalityReasons.has(code)) ||
    (hasFinalityTimingArtifact &&
      (evidenceDiffers || oldSem.status !== newSem.status || reasonDiffers))
  ) {
    classes.push('FINALITY_CHANGE');
  }

  const obsSourceMap = new Map(
    history.evidence.observations.map((o) => [o.id, o.sourceId]),
  );
  const evtSourceMap = new Map(
    history.evidence.events.map((e) => [e.id, e.sourceId]),
  );
  const usedSources = (ids: readonly string[]) =>
    canonicalJson(
      [
        ...new Set(
          ids
            .map((id) => obsSourceMap.get(id) ?? evtSourceMap.get(id))
            .filter((s): s is string => s !== undefined),
        ),
      ].sort(lexical),
    );
  if (
    usedSources(oldSem.evidenceUsed) !== usedSources(newSem.evidenceUsed) ||
    allReasons.some((c) => c.startsWith('SOURCE_') || c.includes('REPLACEMENT'))
  ) {
    classes.push('AUTHORITY_CHANGE');
  }

  if (evidenceDiffers) {
    classes.push('EVIDENCE_SELECTION_CHANGE');
  }

  if (
    (!oldSem.terminal || !newSem.terminal) &&
    (oldSem.status !== newSem.status ||
      allReasons.some(
        (c) => c.endsWith('_POLICY_MISSING') || c.endsWith('_REVIEW'),
      ))
  ) {
    classes.push('POLICY_STATE_CHANGE');
  }

  if (reasonDiffers || classes.length === 0) {
    classes.push('REASON_CHANGE');
  }

  return {
    primaryImpact: classes[0]!,
    impactClasses: classes,
  };
}

function evaluateBoth(
  oldSpec: ClaimSpecV1,
  newSpec: ClaimSpecV1,
  history: SharedHistory,
): {
  diverges: boolean;
  oldFull: ResolutionResult;
  newFull: ResolutionResult;
  oldSem: SemanticResolution;
  newSem: SemanticResolution;
  rawHistoryDigest: string;
} {
  const rawPayload = canonicalJson({
    evidence: history.evidence,
    context: history.context,
  });
  const oldFull = resolve(oldSpec, history.evidence, history.context);
  const rawAfterOld = canonicalJson({
    evidence: history.evidence,
    context: history.context,
  });
  const newFull = resolve(newSpec, history.evidence, history.context);
  const rawAfterNew = canonicalJson({
    evidence: history.evidence,
    context: history.context,
  });
  if (rawAfterOld !== rawPayload || rawAfterNew !== rawPayload) {
    throw new Error(
      'Shared-history invariant violation: resolver execution mutated history input',
    );
  }
  const oldSem = canonicalResolutionResult(oldFull);
  const newSem = canonicalResolutionResult(newFull);
  return {
    diverges: digestResolutionResult(oldSem) !== digestResolutionResult(newSem),
    oldFull,
    newFull,
    oldSem,
    newSem,
    rawHistoryDigest: digest(rawPayload),
  };
}

function makeBaseObs(
  universe: ComparisonUniverse,
  overrides: Partial<EvidenceObservation> = {},
): EvidenceObservation {
  const deadline =
    universe.criticalInstants[universe.criticalInstants.length - 2] ??
    universe.criticalInstants[0]!;
  return {
    id: 'obs-1',
    sourceId: universe.sources[0]!.id,
    entityId: universe.entities[0]!,
    metricId: universe.metrics[0]!,
    definitionId: universe.definitions[0]!,
    value: universe.strikes[0] ?? '0',
    unit: universe.units[0]!,
    reportingPeriod: universe.reportingPeriods[0]!,
    publishedAt: deadline,
    availableAt: deadline,
    status: 'final',
    ...overrides,
  };
}

function buildDirectedHistories(
  oldSpec: ClaimSpecV1,
  newSpec: ClaimSpecV1,
  universe: ComparisonUniverse,
): SharedHistory[] {
  const candidates: SharedHistory[] = [];
  const defaultPeriod = newSpec.reference.reportingPeriod;
  const maxSettle =
    compareTime(oldSpec.timing.settlementAt, newSpec.timing.settlementAt) >= 0
      ? oldSpec.timing.settlementAt
      : newSpec.timing.settlementAt;
  const maxDeadline =
    compareTime(
      oldSpec.timing.publicationDeadline,
      newSpec.timing.publicationDeadline,
    ) >= 0
      ? oldSpec.timing.publicationDeadline
      : newSpec.timing.publicationDeadline;
  const minEnd =
    compareTime(oldSpec.timing.observationEnd, newSpec.timing.observationEnd) <=
    0
      ? oldSpec.timing.observationEnd
      : newSpec.timing.observationEnd;
  const validPub =
    compareTime(
      oldSpec.timing.observationEnd,
      oldSpec.timing.publicationDeadline,
    ) <= 0
      ? oldSpec.timing.publicationDeadline
      : minEnd;

  // 1. Missing-data & eligibility timing sweeps
  for (const settleTime of [
    oldSpec.timing.settlementAt,
    newSpec.timing.settlementAt,
    maxSettle,
    ...universe.criticalInstants,
  ]) {
    candidates.push({
      evidence: { observations: [], events: [] },
      context: { asOf: settleTime },
    });
  }

  // 2. Comparator / strike / payout / rounding / unit boundary sweeps
  const targetValues = new Set<string>([
    ...universe.strikes,
    ...universe.roundingTieValues.map((r) => r.value),
  ]);
  for (const period of universe.reportingPeriods) {
    for (const unit of [oldSpec.reference.unit, newSpec.reference.unit]) {
      for (const value of targetValues) {
        for (const source of universe.sources.slice(0, 2)) {
          candidates.push({
            evidence: {
              observations: [
                makeBaseObs(universe, {
                  id: 'obs-1',
                  sourceId: source.id,
                  value,
                  unit,
                  reportingPeriod: period,
                  publishedAt: validPub,
                  availableAt: validPub,
                }),
              ],
              events: [],
            },
            context: { asOf: maxSettle },
          });
          candidates.push({
            evidence: {
              observations: [
                makeBaseObs(universe, {
                  id: 'obs-1',
                  sourceId: source.id,
                  value,
                  unit,
                  reportingPeriod: period,
                  publishedAt: period.end,
                  availableAt: maxSettle,
                }),
              ],
              events: [],
            },
            context: { asOf: maxSettle },
          });
        }
      }
    }
  }

  // 3. USD denomination conversion probes (including scaled strikes and cross-unit revisions)
  const scaledValues = new Set<string>([
    '1000',
    '31000000000',
    '31.5',
    newSpec.condition.strike,
  ]);
  const oldPow = USD_POWERS[oldSpec.reference.unit];
  const newPow = USD_POWERS[newSpec.reference.unit];
  if (oldPow !== undefined && newPow !== undefined) {
    for (const strike of [oldSpec.condition.strike, newSpec.condition.strike]) {
      for (const targetUnit of ['USD', 'USD_million', 'USD_billion'] as const) {
        const targetPow = USD_POWERS[targetUnit];
        if (targetPow === undefined) continue;
        try {
          const shiftedOld = shiftDecimal(strike, oldPow - targetPow);
          if (isDecimal(shiftedOld)) scaledValues.add(shiftedOld);
          const shiftedNew = shiftDecimal(strike, newPow - targetPow);
          if (isDecimal(shiftedNew)) scaledValues.add(shiftedNew);
        } catch {
          // Ignore decimal overflow beyond bounded 128-char range.
        }
      }
    }
  }
  for (const unit of ['USD', 'USD_million', 'USD_billion'] as const) {
    for (const value of scaledValues) {
      candidates.push({
        evidence: {
          observations: [
            makeBaseObs(universe, {
              id: 'obs-unit',
              unit,
              value,
              reportingPeriod: defaultPeriod,
              publishedAt: maxDeadline,
              availableAt: maxDeadline,
            }),
          ],
          events: [],
        },
        context: { asOf: maxSettle },
      });
    }
  }
  // Cross-unit revision chain probe (tests version-relative units=exact vs convertUSD at Stage 8)
  if (
    oldSpec.policies.units !== newSpec.policies.units &&
    USD_POWERS[newSpec.reference.unit] !== undefined
  ) {
    const altUnit = newSpec.reference.unit === 'USD' ? 'USD_million' : 'USD';
    const altPow = USD_POWERS[altUnit]!;
    const refPow = USD_POWERS[newSpec.reference.unit]!;
    candidates.push({
      evidence: {
        observations: [
          makeBaseObs(universe, {
            id: 'obs-unit-parent',
            unit: altUnit,
            value: shiftDecimal(newSpec.condition.strike, refPow - altPow),
            reportingPeriod: defaultPeriod,
            publishedAt: minEnd,
            availableAt: minEnd,
          }),
          makeBaseObs(universe, {
            id: 'obs-unit-child',
            revises: 'obs-unit-parent',
            unit: newSpec.reference.unit,
            value: admissibleBoundaryValue(newSpec.condition.strike, 1),
            reportingPeriod: defaultPeriod,
            publishedAt: validPub,
            availableAt: validPub,
          }),
        ],
        events: [],
      },
      context: { asOf: maxSettle },
    });
  }

  // 4. Provisional vs final probes
  for (const value of universe.strikes.slice(0, 3)) {
    candidates.push({
      evidence: {
        observations: [
          makeBaseObs(universe, {
            id: 'obs-prov',
            status: 'provisional',
            value,
            reportingPeriod: defaultPeriod,
            publishedAt: maxDeadline,
            availableAt: maxDeadline,
          }),
        ],
        events: [],
      },
      context: { asOf: maxSettle },
    });
  }

  // 5. Timing boundary sweeps (publication & availability & historical attempt)
  for (const t of universe.timePoints) {
    const tSafeAvail = compareTime(t, minEnd) >= 0 ? t : minEnd;
    candidates.push({
      evidence: {
        observations: [
          makeBaseObs(universe, {
            id: 'obs-time',
            value:
              universe.strikes[universe.strikes.length - 1] ??
              newSpec.condition.strike,
            reportingPeriod: defaultPeriod,
            publishedAt: minEnd,
            availableAt: tSafeAvail,
          }),
        ],
        events: [],
      },
      context: { asOf: maxSettle },
    });
    candidates.push({
      evidence: {
        observations: [
          makeBaseObs(universe, {
            id: 'obs-time',
            value:
              universe.strikes[universe.strikes.length - 1] ??
              newSpec.condition.strike,
            reportingPeriod: defaultPeriod,
            publishedAt: t,
            availableAt: compareTime(t, maxSettle) >= 0 ? t : maxSettle,
          }),
        ],
        events: [],
      },
      context: { asOf: maxSettle },
    });
    if (compareTime(t, maxSettle) <= 0) {
      candidates.push({
        evidence: {
          observations: [
            makeBaseObs(universe, {
              id: 'obs-time',
              reportingPeriod: defaultPeriod,
              publishedAt: minEnd,
              availableAt: minEnd,
            }),
          ],
          events: [],
        },
        context: { asOf: maxSettle, settlementAttemptAt: t },
      });
    }
  }

  // 6. Conflicting source authority probes (multi-source & single-source)
  const lowVal = universe.strikes[0] ?? '0';
  const highVal = universe.strikes[universe.strikes.length - 1] ?? '100';
  for (let i = 0; i < universe.sources.length; i++) {
    for (let j = i + 1; j < universe.sources.length; j++) {
      const sA = universe.sources[i]!;
      const sB = universe.sources[j]!;
      candidates.push({
        evidence: {
          observations: [
            makeBaseObs(universe, {
              id: 'obs-a',
              sourceId: sA.id,
              value: highVal,
              reportingPeriod: defaultPeriod,
              publishedAt: minEnd,
              availableAt: minEnd,
            }),
            makeBaseObs(universe, {
              id: 'obs-b',
              sourceId: sB.id,
              value:
                lowVal === highVal
                  ? admissibleBoundaryValue(highVal, -1)
                  : lowVal,
              reportingPeriod: defaultPeriod,
              publishedAt: minEnd,
              availableAt: minEnd,
            }),
          ],
          events: [],
        },
        context: { asOf: maxSettle },
      });
    }
    candidates.push({
      evidence: {
        observations: [
          makeBaseObs(universe, {
            id: 'obs-same-1',
            sourceId: universe.sources[i]!.id,
            value: highVal,
            reportingPeriod: defaultPeriod,
            publishedAt: minEnd,
            availableAt: minEnd,
          }),
          makeBaseObs(universe, {
            id: 'obs-same-2',
            sourceId: universe.sources[i]!.id,
            value:
              lowVal === highVal
                ? admissibleBoundaryValue(highVal, -1)
                : lowVal,
            reportingPeriod: defaultPeriod,
            publishedAt: minEnd,
            availableAt: minEnd,
          }),
        ],
        events: [],
      },
      context: { asOf: maxSettle },
    });
  }

  // 7. Outage & replacement activation probes
  for (const s of universe.sources) {
    if (!s.replaces) continue;
    const parentObs = makeBaseObs(universe, {
      id: 'obs-parent',
      sourceId: s.replaces,
      value: lowVal,
      reportingPeriod: defaultPeriod,
      publishedAt: minEnd,
      availableAt: minEnd,
    });
    const backupObs = makeBaseObs(universe, {
      id: 'obs-backup',
      sourceId: s.id,
      value: highVal === lowVal ? admissibleBoundaryValue(highVal, 1) : highVal,
      reportingPeriod: defaultPeriod,
      publishedAt: minEnd,
      availableAt: minEnd,
    });
    candidates.push({
      evidence: { observations: [backupObs], events: [] },
      context: { asOf: maxSettle },
    });
    candidates.push({
      evidence: {
        observations: [parentObs, backupObs],
        events: [
          {
            id: 'evt-outage',
            type: 'sourceOutage',
            sourceId: s.replaces,
            entityId: newSpec.reference.entityId,
            metricId: newSpec.reference.metricId,
            occurredAt: minEnd,
            availableAt: minEnd,
          },
        ],
      },
      context: { asOf: maxSettle },
    });
    candidates.push({
      evidence: {
        observations: [backupObs],
        events: [
          {
            id: 'evt-outage',
            type: 'sourceOutage',
            sourceId: s.replaces,
            entityId: newSpec.reference.entityId,
            metricId: newSpec.reference.metricId,
            occurredAt: minEnd,
            availableAt: minEnd,
          },
        ],
      },
      context: { asOf: maxSettle },
    });
  }

  // 8. Structural contingency probes
  for (const type of [
    'metricDiscontinuation',
    'definitionDrift',
    'calendarChange',
    'corporateAction',
    'sourceReplacement',
  ] as const) {
    candidates.push({
      evidence: {
        observations: [
          makeBaseObs(universe, {
            id: 'obs-1',
            reportingPeriod: defaultPeriod,
            publishedAt: minEnd,
            availableAt: minEnd,
          }),
        ],
        events: [
          {
            id: `evt-${type}`,
            type,
            sourceId: universe.sources[0]!.id,
            entityId: newSpec.reference.entityId,
            metricId: newSpec.reference.metricId,
            occurredAt: minEnd,
            availableAt: minEnd,
          },
        ],
      },
      context: { asOf: maxSettle },
    });
  }

  // 9. Definition / entity / metric / reporting-period mismatch probes
  if (
    universe.definitions.length > 1 ||
    universe.entities.length > 1 ||
    universe.metrics.length > 1 ||
    universe.reportingPeriods.length > 1
  ) {
    for (const defId of universe.definitions) {
      for (const entityId of universe.entities) {
        for (const metricId of universe.metrics) {
          for (const reportingPeriod of universe.reportingPeriods) {
            const safePub =
              compareTime(reportingPeriod.end, maxSettle) <= 0
                ? reportingPeriod.end
                : minEnd;
            candidates.push({
              evidence: {
                observations: [
                  makeBaseObs(universe, {
                    id: 'obs-ref',
                    entityId,
                    metricId,
                    definitionId: defId,
                    reportingPeriod,
                    publishedAt: safePub,
                    availableAt: safePub,
                  }),
                ],
                events: [],
              },
              context: { asOf: maxSettle },
            });
          }
        }
      }
    }
  }

  return candidates;
}

function materializeCommandSteps(
  universe: ComparisonUniverse,
  steps: readonly ImpactCommandStep[],
): SharedHistory | undefined {
  const observations: EvidenceObservation[] = [];
  const events: WorldEvent[] = [];
  let context: EvaluationContext = {
    asOf:
      universe.criticalInstants[universe.criticalInstants.length - 1] ??
      universe.timePoints[universe.timePoints.length - 1]!,
  };

  const defaultEntity = universe.entities[0]!;
  const defaultMetric = universe.metrics[0]!;
  const defaultDef = universe.definitions[0]!;
  const defaultUnit = universe.units[0]!;
  const defaultPeriod = universe.reportingPeriods[0]!;

  for (const step of steps) {
    if (
      step.kind === 'publishObservation' ||
      step.kind === 'reviseObservation' ||
      step.kind === 'publishLateObservation'
    ) {
      const id = step.observationId ?? `obs-${step.step}`;
      const pub =
        step.publishedAt ??
        universe.criticalInstants[1] ??
        universe.timePoints[0]!;
      const avail =
        step.availableAt && compareTime(step.availableAt, pub) >= 0
          ? step.availableAt
          : pub;
      if (step.revises && !observations.some((o) => o.id === step.revises)) {
        continue;
      }
      observations.push({
        id,
        sourceId: step.sourceId ?? universe.sources[0]!.id,
        entityId: defaultEntity,
        metricId: defaultMetric,
        definitionId: defaultDef,
        value: step.value ?? universe.strikes[0] ?? '0',
        unit: step.unit ?? defaultUnit,
        reportingPeriod: defaultPeriod,
        publishedAt: pub,
        availableAt: avail,
        status: step.status ?? 'final',
        ...(step.revises !== undefined ? { revises: step.revises } : {}),
      });
    } else if (
      step.kind === 'injectOutage' ||
      step.kind === 'injectReplacement' ||
      step.kind === 'injectStructuralEvent'
    ) {
      const occ =
        step.occurredAt ??
        universe.criticalInstants[1] ??
        universe.timePoints[0]!;
      const avail =
        step.availableAt && compareTime(step.availableAt, occ) >= 0
          ? step.availableAt
          : occ;
      const type: WorldEvent['type'] =
        step.kind === 'injectOutage'
          ? 'sourceOutage'
          : step.kind === 'injectReplacement'
            ? 'sourceReplacement'
            : 'metricDiscontinuation';
      events.push({
        id: step.eventId ?? `evt-${step.step}`,
        sourceId: step.sourceId ?? universe.sources[0]!.id,
        entityId: defaultEntity,
        metricId: defaultMetric,
        occurredAt: occ,
        availableAt: avail,
        type,
      });
    } else if (step.kind === 'setEvaluationContext') {
      const asOf = step.asOf ?? context.asOf;
      context = {
        asOf,
        ...(step.settlementAttemptAt &&
        compareTime(step.settlementAttemptAt, asOf) <= 0
          ? { settlementAttemptAt: step.settlementAttemptAt }
          : {}),
      };
    }
  }

  const evidence: EvidenceSet = { observations, events };
  if (
    !EvidenceSetSchema.safeParse(evidence).success ||
    !EvaluationContextSchema.safeParse(context).success
  ) {
    return undefined;
  }
  return { evidence, context, commands: [...steps] };
}

function buildDirectedStatefulSequences(
  oldSpec: ClaimSpecV1,
  newSpec: ClaimSpecV1,
  universe: ComparisonUniverse,
): ImpactCommandStep[][] {
  const sequences: ImpactCommandStep[][] = [];
  const primary = universe.sources[0]!.id;
  const secondary = universe.sources[1]?.id ?? primary;
  const lowVal = universe.strikes[0] ?? '0';
  const highVal =
    universe.strikes[universe.strikes.length - 1] === lowVal
      ? admissibleBoundaryValue(lowVal, 1)
      : universe.strikes[universe.strikes.length - 1]!;
  const obsEnd =
    compareTime(oldSpec.timing.observationEnd, newSpec.timing.observationEnd) >=
    0
      ? oldSpec.timing.observationEnd
      : newSpec.timing.observationEnd;
  const minDet =
    compareTime(
      oldSpec.timing.determinationAt,
      newSpec.timing.determinationAt,
    ) <= 0
      ? oldSpec.timing.determinationAt
      : newSpec.timing.determinationAt;
  const maxDet =
    compareTime(
      oldSpec.timing.determinationAt,
      newSpec.timing.determinationAt,
    ) >= 0
      ? oldSpec.timing.determinationAt
      : newSpec.timing.determinationAt;
  const maxSettle =
    compareTime(oldSpec.timing.settlementAt, newSpec.timing.settlementAt) >= 0
      ? oldSpec.timing.settlementAt
      : newSpec.timing.settlementAt;
  const postDet = safeAddSeconds(minDet, 1);
  const preDet = safeAddSeconds(minDet, -1);
  const validPub =
    compareTime(obsEnd, minDet) <= 0 ? obsEnd : oldSpec.timing.observationEnd;

  // Classic correction-cutoff divergence: publish -> determine -> post-determination revise -> settle
  if (postDet !== undefined && compareTime(postDet, maxSettle) <= 0) {
    sequences.push([
      {
        step: 1,
        kind: 'publishObservation',
        observationId: 'obs-1',
        sourceId: primary,
        value: highVal,
        unit: newSpec.reference.unit,
        status: 'final',
        publishedAt: validPub,
        availableAt: validPub,
        summary: `${primary} publishes ${highVal} at ${validPub}`,
      },
      {
        step: 2,
        kind: 'setEvaluationContext',
        asOf: minDet,
        summary: `determination cutoff reached at ${minDet}`,
      },
      {
        step: 3,
        kind: 'reviseObservation',
        observationId: 'obs-2',
        revises: 'obs-1',
        sourceId: primary,
        value: lowVal,
        unit: newSpec.reference.unit,
        status: 'final',
        publishedAt: compareTime(validPub, maxDet) <= 0 ? validPub : postDet,
        availableAt: postDet,
        summary: `${primary} revises obs-1 to ${lowVal} available at ${postDet}`,
      },
      {
        step: 4,
        kind: 'setEvaluationContext',
        asOf: maxSettle,
        summary: `settlement attempted at ${maxSettle}`,
      },
    ]);
  }

  // Late publication between determination windows
  if (preDet !== undefined) {
    sequences.push([
      {
        step: 1,
        kind: 'publishLateObservation',
        observationId: 'obs-late',
        sourceId: primary,
        value: highVal,
        unit: newSpec.reference.unit,
        status: 'final',
        publishedAt: preDet,
        availableAt: maxSettle,
        summary: `${primary} publishes ${highVal} late with retrieval at ${maxSettle}`,
      },
      {
        step: 2,
        kind: 'setEvaluationContext',
        asOf: maxSettle,
        summary: `settlement attempted at ${maxSettle}`,
      },
    ]);
  }

  // Conflict & replacement sequence
  if (universe.sources.length > 1) {
    sequences.push([
      {
        step: 1,
        kind: 'publishObservation',
        observationId: 'obs-a',
        sourceId: primary,
        value: highVal,
        unit: newSpec.reference.unit,
        status: 'final',
        publishedAt: validPub,
        availableAt: validPub,
        summary: `${primary} publishes ${highVal} at ${validPub}`,
      },
      {
        step: 2,
        kind: 'publishObservation',
        observationId: 'obs-b',
        sourceId: secondary,
        value: lowVal,
        unit: newSpec.reference.unit,
        status: 'final',
        publishedAt: validPub,
        availableAt: validPub,
        summary: `${secondary} publishes ${lowVal} at ${validPub}`,
      },
      {
        step: 3,
        kind: 'setEvaluationContext',
        asOf: maxSettle,
        summary: `settlement attempted at ${maxSettle}`,
      },
    ]);
  }

  return sequences;
}

function generateRandomSnapshotHistory(
  rng: SeededRng,
  universe: ComparisonUniverse,
): SharedHistory {
  const obsCount = rng.int(0, 4);
  const observations: EvidenceObservation[] = [];
  const events: WorldEvent[] = [];
  const period = rng.pick(universe.reportingPeriods);

  for (let i = 0; i < obsCount; i++) {
    const useTie = universe.roundingTieValues.length > 0 && rng.bool(0.3);
    const tiePick = useTie ? rng.pick(universe.roundingTieValues) : undefined;
    const pub = rng.pick(universe.timePoints);
    const availChoices = universe.timePoints.filter(
      (t) => compareTime(t, pub) >= 0,
    );
    const avail = availChoices.length ? rng.pick(availChoices) : pub;
    const parentCandidate =
      observations.length > 0 && rng.bool(0.3)
        ? rng.pick(observations)
        : undefined;
    const sourceId = parentCandidate
      ? parentCandidate.sourceId
      : rng.pick(universe.sources).id;
    const pubTime =
      parentCandidate && compareTime(pub, parentCandidate.publishedAt) < 0
        ? parentCandidate.publishedAt
        : pub;
    const availTime =
      parentCandidate && compareTime(avail, parentCandidate.availableAt) < 0
        ? compareTime(parentCandidate.availableAt, pubTime) >= 0
          ? parentCandidate.availableAt
          : pubTime
        : compareTime(avail, pubTime) >= 0
          ? avail
          : pubTime;

    observations.push({
      id: `obs-${i + 1}`,
      sourceId,
      entityId: rng.pick(universe.entities),
      metricId: rng.pick(universe.metrics),
      definitionId: rng.pick(universe.definitions),
      value: tiePick ? tiePick.value : rng.pick(universe.strikes),
      unit: tiePick ? tiePick.unit : rng.pick(universe.units),
      reportingPeriod: period,
      publishedAt: pubTime,
      availableAt: availTime,
      status: rng.bool(0.25) ? 'provisional' : 'final',
      ...(parentCandidate ? { revises: parentCandidate.id } : {}),
    });
  }

  if (rng.bool(0.45)) {
    const evtCount = rng.int(1, 2);
    for (let i = 0; i < evtCount; i++) {
      const occ = rng.pick(universe.criticalInstants);
      const availPool = universe.timePoints.filter(
        (t) => compareTime(t, occ) >= 0,
      );
      events.push({
        id: `evt-${i + 1}`,
        type: rng.pick([
          'sourceOutage',
          'sourceReplacement',
          'metricDiscontinuation',
          'definitionDrift',
          'calendarChange',
          'corporateAction',
        ] as const),
        sourceId: rng.pick(universe.sources).id,
        entityId: rng.pick(universe.entities),
        metricId: rng.pick(universe.metrics),
        occurredAt: occ,
        availableAt: availPool.length ? rng.pick(availPool) : occ,
      });
    }
  }

  const asOf = rng.pick(universe.criticalInstants);
  const prior = universe.timePoints.filter((t) => compareTime(t, asOf) <= 0);
  const context: EvaluationContext = {
    asOf,
    ...(rng.bool(0.2) && prior.length > 0
      ? { settlementAttemptAt: rng.pick(prior) }
      : {}),
  };

  return { evidence: { observations, events }, context };
}

function generateStatefulSequence(
  rng: SeededRng,
  universe: ComparisonUniverse,
  maxSteps: number,
): ImpactCommandStep[] {
  const steps: ImpactCommandStep[] = [];
  const createdObs: EvidenceObservation[] = [];
  const stepCount = rng.int(2, maxSteps);
  const timePool = universe.timePoints;

  for (let i = 1; i <= stepCount; i++) {
    const canRevise = createdObs.length > 0;
    const roll = rng.next();
    if (roll < 0.25 && canRevise) {
      const parent = rng.pick(createdObs);
      const pubPool = timePool.filter(
        (t) => compareTime(t, parent.publishedAt) >= 0,
      );
      const pub = pubPool.length ? rng.pick(pubPool) : parent.publishedAt;
      const availPool = timePool.filter(
        (t) =>
          compareTime(t, pub) >= 0 && compareTime(t, parent.availableAt) >= 0,
      );
      const avail = availPool.length ? rng.pick(availPool) : pub;
      const id = `obs-${i}`;
      const val = rng.pick(universe.strikes);
      createdObs.push({
        id,
        sourceId: parent.sourceId,
        entityId: universe.entities[0]!,
        metricId: universe.metrics[0]!,
        definitionId: universe.definitions[0]!,
        value: val,
        unit: rng.pick(universe.units),
        reportingPeriod: universe.reportingPeriods[0]!,
        publishedAt: pub,
        availableAt: avail,
        status: rng.bool(0.25) ? 'provisional' : 'final',
        revises: parent.id,
      });
      steps.push({
        step: i,
        kind: 'reviseObservation',
        observationId: id,
        revises: parent.id,
        sourceId: parent.sourceId,
        value: val,
        unit: createdObs[createdObs.length - 1]!.unit,
        status: createdObs[createdObs.length - 1]!.status,
        publishedAt: pub,
        availableAt: avail,
        summary: `${parent.sourceId} revises ${parent.id} to ${val} available at ${avail}`,
      });
    } else if (roll < 0.65) {
      const sourceId = rng.pick(universe.sources).id;
      const pub = rng.pick(timePool);
      const availPool = timePool.filter((t) => compareTime(t, pub) >= 0);
      const avail = availPool.length ? rng.pick(availPool) : pub;
      const id = `obs-${i}`;
      const useTie = universe.roundingTieValues.length > 0 && rng.bool(0.25);
      const tie = useTie ? rng.pick(universe.roundingTieValues) : undefined;
      const val = tie ? tie.value : rng.pick(universe.strikes);
      const unit = tie ? tie.unit : rng.pick(universe.units);
      const status = rng.bool(0.25) ? 'provisional' : 'final';
      createdObs.push({
        id,
        sourceId,
        entityId: universe.entities[0]!,
        metricId: universe.metrics[0]!,
        definitionId: universe.definitions[0]!,
        value: val,
        unit,
        reportingPeriod: universe.reportingPeriods[0]!,
        publishedAt: pub,
        availableAt: avail,
        status,
      });
      steps.push({
        step: i,
        kind: 'publishObservation',
        observationId: id,
        sourceId,
        value: val,
        unit,
        status,
        publishedAt: pub,
        availableAt: avail,
        summary: `${sourceId} publishes ${val} at ${pub} (available ${avail})`,
      });
    } else if (roll < 0.85) {
      const occ = rng.pick(universe.criticalInstants);
      const availPool = timePool.filter((t) => compareTime(t, occ) >= 0);
      const avail = availPool.length ? rng.pick(availPool) : occ;
      const sourceId = rng.pick(universe.sources).id;
      const kind = rng.pick([
        'injectOutage',
        'injectReplacement',
        'injectStructuralEvent',
      ] as const);
      steps.push({
        step: i,
        kind,
        eventId: `evt-${i}`,
        sourceId,
        occurredAt: occ,
        availableAt: avail,
        summary: `${kind} on ${sourceId} at ${occ}`,
      });
    } else {
      const asOf = rng.pick(universe.criticalInstants);
      const prior = timePool.filter((t) => compareTime(t, asOf) <= 0);
      const settleAttempt =
        rng.bool(0.25) && prior.length > 0 ? rng.pick(prior) : undefined;
      steps.push({
        step: i,
        kind: 'setEvaluationContext',
        asOf,
        ...(settleAttempt !== undefined
          ? { settlementAttemptAt: settleAttempt }
          : {}),
        summary: `evaluate at asOf=${asOf}${settleAttempt ? ` (attempt ${settleAttempt})` : ''}`,
      });
    }
  }

  // Ensure a final evaluation step reaches settlement context cleanly.
  steps.push({
    step: steps.length + 1,
    kind: 'setEvaluationContext',
    asOf: universe.criticalInstants[universe.criticalInstants.length - 1]!,
    summary: `evaluate at ${universe.criticalInstants[universe.criticalInstants.length - 1]!}`,
  });
  return steps;
}

function measureHistory(history: SharedHistory): number[] {
  const distinctSources = new Set([
    ...history.evidence.observations.map((o) => o.sourceId),
    ...history.evidence.events.map((e) => e.sourceId),
  ]).size;
  const revisions = history.evidence.observations.filter(
    (o) => o.revises !== undefined,
  ).length;
  const timestamps = new Set<string>([history.context.asOf]);
  if (history.context.settlementAttemptAt) {
    timestamps.add(history.context.settlementAttemptAt);
  }
  for (const o of history.evidence.observations) {
    timestamps.add(o.publishedAt);
    timestamps.add(o.availableAt);
  }
  for (const e of history.evidence.events) {
    timestamps.add(e.occurredAt);
    timestamps.add(e.availableAt);
  }
  const availDelays = history.evidence.observations.filter(
    (o) => o.availableAt !== o.publishedAt,
  ).length;
  return [
    history.commands?.length ?? 0,
    history.evidence.observations.length + history.evidence.events.length,
    distinctSources,
    revisions,
    timestamps.size,
    availDelays,
    history.context.settlementAttemptAt ? 1 : 0,
  ];
}

function strictlySmaller(a: number[], b: number[]): boolean {
  for (let i = 0; i < a.length; i++) {
    if (a[i]! < b[i]!) return true;
    if (a[i]! > b[i]!) return false;
  }
  return false;
}

export function shrinkWitnessHistory(
  oldSpec: ClaimSpecV1,
  newSpec: ClaimSpecV1,
  initial: SharedHistory,
  universe: ComparisonUniverse,
): { history: SharedHistory; shrink: ShrinkStats } {
  const origHadGenericDefect = hasGenericIntegrityDefect(initial);
  let current: SharedHistory = structuredClone(initial);
  let steps = 0;

  const accepts = (candidate: SharedHistory): boolean => {
    // Reject generator/shrinker integrity artifacts unless the starting witness itself had one.
    if (!origHadGenericDefect && hasGenericIntegrityDefect(candidate)) {
      return false;
    }
    const nextEval = evaluateBoth(oldSpec, newSpec, candidate);
    if (!nextEval.diverges) return false;
    return true;
  };

  // Phase 1: shrink stateful command sequence if present
  if (current.commands && current.commands.length > 0) {
    let changed = true;
    while (changed) {
      changed = false;
      const cmds = current.commands!;
      for (let i = 0; i < cmds.length; i++) {
        if (cmds.length <= 1) break;
        const reduced = cmds.filter((_, idx) => idx !== i);
        const materialized = materializeCommandSteps(universe, reduced);
        if (!materialized) continue;
        if (accepts(materialized)) {
          current = materialized;
          steps += 1;
          changed = true;
          break;
        }
      }
    }
  }

  // Phase 2: 1-minimal drop on observations & events & context
  let changed = true;
  while (changed) {
    changed = false;

    if (current.context.settlementAttemptAt !== undefined) {
      const noAttempt: SharedHistory = {
        ...current,
        context: { asOf: current.context.asOf },
      };
      if (accepts(noAttempt)) {
        current = noAttempt;
        steps += 1;
        changed = true;
        continue;
      }
    }

    for (let i = 0; i < current.evidence.events.length; i++) {
      const next: SharedHistory = {
        ...current,
        evidence: {
          observations: current.evidence.observations,
          events: current.evidence.events.filter((_, idx) => idx !== i),
        },
      };
      if (accepts(next)) {
        current = next;
        steps += 1;
        changed = true;
        break;
      }
    }
    if (changed) continue;

    for (let i = 0; i < current.evidence.observations.length; i++) {
      const target = current.evidence.observations[i]!;
      const remaining = current.evidence.observations
        .filter((_, idx) => idx !== i)
        .map((o) => {
          if (o.revises !== target.id) return o;
          const rest = { ...o };
          delete rest.revises;
          return rest;
        });
      const candidateWithout = {
        ...current,
        evidence: { observations: remaining, events: current.evidence.events },
      };
      if (
        strictlySmaller(
          measureHistory(candidateWithout),
          measureHistory(current),
        ) &&
        accepts(candidateWithout)
      ) {
        current = candidateWithout;
        steps += 1;
        changed = true;
        break;
      }
    }
    if (changed) continue;

    // Try detaching revises link if unnecessary
    for (let i = 0; i < current.evidence.observations.length; i++) {
      const obs = current.evidence.observations[i]!;
      if (obs.revises === undefined) continue;
      const cloned = structuredClone(current);
      delete cloned.evidence.observations[i]!.revises;
      if (accepts(cloned)) {
        current = cloned;
        steps += 1;
        changed = true;
        break;
      }
    }
    if (changed) continue;

    // Try collapsing availableAt down to publishedAt / occurredAt
    for (let i = 0; i < current.evidence.observations.length; i++) {
      const obs = current.evidence.observations[i]!;
      if (obs.availableAt === obs.publishedAt) continue;
      const cloned = structuredClone(current);
      cloned.evidence.observations[i]!.availableAt = obs.publishedAt;
      if (
        strictlySmaller(measureHistory(cloned), measureHistory(current)) &&
        accepts(cloned)
      ) {
        current = cloned;
        steps += 1;
        changed = true;
        break;
      }
    }
  }

  if (current.commands && current.commands.length > 0) {
    const obsMap = new Map(current.evidence.observations.map((o) => [o.id, o]));
    const evtMap = new Map(current.evidence.events.map((e) => [e.id, e]));
    const synced: ImpactCommandStep[] = [];
    for (const cmd of current.commands) {
      if (
        cmd.kind === 'publishObservation' ||
        cmd.kind === 'reviseObservation' ||
        cmd.kind === 'publishLateObservation'
      ) {
        const obs = cmd.observationId
          ? obsMap.get(cmd.observationId)
          : undefined;
        if (!obs) continue;
        const copy: ImpactCommandStep = {
          ...cmd,
          availableAt: obs.availableAt,
        };
        if (copy.kind === 'reviseObservation' && obs.revises === undefined) {
          copy.kind = 'publishObservation';
          delete copy.revises;
          copy.summary = `${obs.sourceId} publishes ${obs.value} available at ${obs.availableAt}`;
        }
        synced.push(copy);
      } else if (
        cmd.kind === 'injectOutage' ||
        cmd.kind === 'injectReplacement' ||
        cmd.kind === 'injectStructuralEvent'
      ) {
        if (!cmd.eventId || !evtMap.has(cmd.eventId)) continue;
        synced.push({ ...cmd });
      } else if (cmd.kind === 'setEvaluationContext') {
        if (
          cmd.settlementAttemptAt !== undefined &&
          current.context.settlementAttemptAt === undefined
        ) {
          continue;
        }
        synced.push({ ...cmd });
      }
    }
    current = {
      ...current,
      commands: synced.map((step, idx) => ({ ...step, step: idx + 1 })),
    };
  }

  return {
    history: current,
    shrink: {
      initialObservations: initial.evidence.observations.length,
      shrunkObservations: current.evidence.observations.length,
      initialEvents: initial.evidence.events.length,
      shrunkEvents: current.evidence.events.length,
      initialCommands: initial.commands?.length ?? 0,
      shrunkCommands: current.commands?.length ?? 0,
      reductionSteps: steps,
      minimality: '1-minimal-under-configured-shrink-passes',
    },
  };
}

interface AtomicDeltaGroup {
  deltas: StructuralDeltaEntry[];
  applyTo: (spec: ClaimSpecV1) => void;
}

function buildAtomicDeltaGroups(
  deltas: readonly StructuralDeltaEntry[],
  newSpec: ClaimSpecV1,
): AtomicDeltaGroup[] {
  const used = new Set<string>();
  const groups: AtomicDeltaGroup[] = [];

  const findById = (id: string) => deltas.find((d) => d.id === id);

  // Group start bounds (/timing/observationStart + /reference/reportingPeriod/start)
  const tStart = findById('timing-observationStart');
  const pStart = findById('period-start');
  if (tStart || pStart) {
    const members = [tStart, pStart].filter(
      (x): x is StructuralDeltaEntry => x !== undefined,
    );
    members.forEach((m) => used.add(m.id));
    groups.push({
      deltas: members,
      applyTo: (target) => {
        if (tStart)
          target.timing.observationStart = newSpec.timing.observationStart;
        if (pStart)
          target.reference.reportingPeriod.start =
            newSpec.reference.reportingPeriod.start;
      },
    });
  }

  // Group end bounds (/timing/observationEnd + /reference/reportingPeriod/end)
  const tEnd = findById('timing-observationEnd');
  const pEnd = findById('period-end');
  if (tEnd || pEnd) {
    const members = [tEnd, pEnd].filter(
      (x): x is StructuralDeltaEntry => x !== undefined,
    );
    members.forEach((m) => used.add(m.id));
    groups.push({
      deltas: members,
      applyTo: (target) => {
        if (tEnd) target.timing.observationEnd = newSpec.timing.observationEnd;
        if (pEnd)
          target.reference.reportingPeriod.end =
            newSpec.reference.reportingPeriod.end;
      },
    });
  }

  // Group coupled SOURCE_PRIORITY_CHANGE permutations (overlapping old/new priority values)
  const prioDeltas = deltas.filter(
    (d) =>
      !used.has(d.id) &&
      d.category === 'SOURCE_PRIORITY_CHANGE' &&
      d.sourceId !== undefined,
  );
  const visitedPrio = new Set<string>();
  for (const seed of prioDeltas) {
    if (visitedPrio.has(seed.id)) continue;
    const comp: StructuralDeltaEntry[] = [seed];
    visitedPrio.add(seed.id);
    const frontier = new Set<unknown>([seed.oldValue, seed.newValue]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const other of prioDeltas) {
        if (visitedPrio.has(other.id)) continue;
        if (frontier.has(other.oldValue) || frontier.has(other.newValue)) {
          visitedPrio.add(other.id);
          comp.push(other);
          frontier.add(other.oldValue);
          frontier.add(other.newValue);
          grew = true;
        }
      }
    }
    if (comp.length >= 2) {
      comp.forEach((d) => used.add(d.id));
      groups.push({
        deltas: comp,
        applyTo: (target) => {
          for (const d of comp) {
            const idx = target.sources.findIndex((s) => s.id === d.sourceId);
            if (idx >= 0) {
              target.sources[idx]!.priority = d.newValue as number;
            }
          }
        },
      });
    }
  }

  // Group all remaining deltas individually, syncing dispute if needed when a policy asks for "review"
  for (const delta of deltas) {
    if (used.has(delta.id)) continue;
    used.add(delta.id);
    groups.push({
      deltas: [delta],
      applyTo: (target) => {
        if (delta.path === '/reference/entityId')
          target.reference.entityId = newSpec.reference.entityId;
        else if (delta.path === '/reference/metricId')
          target.reference.metricId = newSpec.reference.metricId;
        else if (delta.path === '/reference/definitionId')
          target.reference.definitionId = newSpec.reference.definitionId;
        else if (delta.path === '/reference/unit')
          target.reference.unit = newSpec.reference.unit;
        else if (delta.path === '/reference/reportingPeriod/id')
          target.reference.reportingPeriod.id =
            newSpec.reference.reportingPeriod.id;
        else if (delta.path === '/reference/reportingPeriod/calendar')
          target.reference.reportingPeriod.calendar =
            newSpec.reference.reportingPeriod.calendar;
        else if (delta.path === '/condition/comparator')
          target.condition.comparator = newSpec.condition.comparator;
        else if (delta.path === '/condition/strike')
          target.condition.strike = newSpec.condition.strike;
        else if (delta.path === '/timing/publicationDeadline')
          target.timing.publicationDeadline =
            newSpec.timing.publicationDeadline;
        else if (delta.path === '/timing/determinationAt')
          target.timing.determinationAt = newSpec.timing.determinationAt;
        else if (delta.path === '/timing/settlementAt')
          target.timing.settlementAt = newSpec.timing.settlementAt;
        else if (delta.path === '/payout/currency')
          target.payout.currency = newSpec.payout.currency;
        else if (delta.path === '/payout/yes')
          target.payout.yes = newSpec.payout.yes;
        else if (delta.path === '/payout/no')
          target.payout.no = newSpec.payout.no;
        else if (delta.path === '/policies/dispute/processId') {
          if (newSpec.policies.dispute)
            target.policies.dispute = structuredClone(newSpec.policies.dispute);
          else delete target.policies.dispute;
        } else if (delta.path.startsWith('/policies/')) {
          const policyKey = delta.path.slice(
            '/policies/'.length,
          ) as keyof ClaimSpecV1['policies'];
          if (newSpec.policies[policyKey] !== undefined) {
            (target.policies as Record<string, unknown>)[policyKey] =
              structuredClone(newSpec.policies[policyKey]);
            if (
              newSpec.policies[policyKey] === 'review' &&
              !target.policies.dispute &&
              newSpec.policies.dispute
            ) {
              target.policies.dispute = structuredClone(
                newSpec.policies.dispute,
              );
            }
          } else {
            delete (target.policies as Record<string, unknown>)[policyKey];
          }
        } else if (delta.sourceId !== undefined) {
          const idx = target.sources.findIndex((s) => s.id === delta.sourceId);
          if (delta.category === 'SOURCE_PRIORITY_CHANGE' && idx >= 0) {
            target.sources[idx]!.priority = delta.newValue as number;
          } else if (
            delta.category === 'SOURCE_REPLACEMENT_CHANGE' &&
            idx >= 0
          ) {
            if (typeof delta.newValue === 'string') {
              target.sources[idx]!.replaces = delta.newValue;
            } else {
              delete target.sources[idx]!.replaces;
            }
          } else {
            const newSource = newSpec.sources.find(
              (s) => s.id === delta.sourceId,
            );
            if (!newSource && idx >= 0) {
              target.sources.splice(idx, 1);
            } else if (newSource && idx >= 0) {
              target.sources[idx] = structuredClone(newSource);
            } else if (newSource && idx < 0) {
              target.sources.push(structuredClone(newSource));
            }
          }
        }
      },
    });
  }

  return groups;
}

export function reduceRelevantDeltas(
  oldSpec: ClaimSpecV1,
  newSpec: ClaimSpecV1,
  structuralDelta: readonly StructuralDeltaEntry[],
  witnessHistory: SharedHistory,
  newSem: SemanticResolution,
): DeltaRelevanceReport {
  if (structuralDelta.length === 0) {
    return {
      relevantForThisWitness: [],
      irrelevantForThisWitness: [],
      undetermined: [],
      note: 'No structural rule changes present.',
    };
  }
  if (structuralDelta.length === 1) {
    return {
      relevantForThisWitness: [...structuralDelta],
      irrelevantForThisWitness: [],
      undetermined: [],
      note: 'Relevance is established relative to this witness only.',
    };
  }

  const groups = buildAtomicDeltaGroups(structuralDelta, newSpec);
  const newSemDigest = digestResolutionResult(newSem);
  const applyGroups = (indices: number[]): ClaimSpecV1 | undefined => {
    const candidate = structuredClone(oldSpec);
    for (const idx of indices) {
      groups[idx]!.applyTo(candidate);
    }
    const validation = validateClaim(candidate);
    return validation.valid ? validation.spec : undefined;
  };

  let kept = groups.map((_, i) => i);
  for (let pass = 0; pass < groups.length; pass++) {
    let removedAny = false;
    for (let pos = 0; pos < kept.length; pos++) {
      if (kept.length <= 1) break;
      const trial = kept.filter((_, idx) => idx !== pos);
      const patched = applyGroups(trial);
      if (!patched) continue;
      const patchedSem = canonicalResolutionResult(
        resolve(patched, witnessHistory.evidence, witnessHistory.context),
      );
      if (digestResolutionResult(patchedSem) === newSemDigest) {
        kept = trial;
        removedAny = true;
        break;
      }
    }
    if (!removedAny) break;
  }

  const keptSet = new Set(kept);
  const relevantForThisWitness: StructuralDeltaEntry[] = [];
  const irrelevantForThisWitness: StructuralDeltaEntry[] = [];
  const undetermined: StructuralDeltaEntry[] = [];

  for (let i = 0; i < groups.length; i++) {
    if (!keptSet.has(i)) {
      irrelevantForThisWitness.push(...groups[i]!.deltas);
      continue;
    }
    if (kept.length === 1) {
      relevantForThisWitness.push(...groups[i]!.deltas);
      continue;
    }
    const trialWithout = kept.filter((idx) => idx !== i);
    const hybridWithout = applyGroups(trialWithout);
    if (!hybridWithout) {
      // Static cross-field ClaimSpec constraint prevents testing this delta in isolation.
      undetermined.push(...groups[i]!.deltas);
    } else {
      relevantForThisWitness.push(...groups[i]!.deltas);
    }
  }

  const byPath = (a: StructuralDeltaEntry, b: StructuralDeltaEntry) =>
    lexical(a.path, b.path) || lexical(a.id, b.id);
  relevantForThisWitness.sort(byPath);
  irrelevantForThisWitness.sort(byPath);
  undetermined.sort(byPath);

  return {
    relevantForThisWitness,
    irrelevantForThisWitness,
    undetermined,
    note: 'Relevance is relative to this witness only; fields in irrelevantForThisWitness may diverge under other histories, and undetermined fields could not be tested in isolation due to coupled ClaimSpec invariants.',
  };
}

function summarizeProvenanceComparison(
  oldSpecDigest: string,
  newSpecDigest: string,
  oldProvInput: unknown,
  newProvInput: unknown,
  oldManifestResult: ReturnType<typeof validateProvenanceManifest> | undefined,
  newManifestResult: ReturnType<typeof validateProvenanceManifest> | undefined,
  semanticSpecChanged: boolean,
): ProvenanceComparisonSummary {
  if (
    !oldProvInput ||
    !newProvInput ||
    !oldManifestResult ||
    !newManifestResult
  ) {
    return {
      provided: false,
      provenanceChanged: false,
      sourceDocumentsChanged: false,
      sourceBindingsChanged: false,
      note: 'Supply --old-provenance and --new-provenance manifests to associate changed fields with source rules.',
    };
  }
  const oldM = oldProvInput as ProvenanceManifestV1;
  const newM = newProvInput as ProvenanceManifestV1;
  const oldDocsCanon = canonicalJson(
    [...oldM.documents].sort((a, b) => lexical(a.id, b.id)),
  );
  const newDocsCanon = canonicalJson(
    [...newM.documents].sort((a, b) => lexical(a.id, b.id)),
  );
  const sourceDocumentsChanged = oldDocsCanon !== newDocsCanon;

  const oldBindingsCanon = canonicalJson(
    [...oldM.bindings].sort((a, b) =>
      lexical(
        `${a.claimPath}\u0000${a.documentId}`,
        `${b.claimPath}\u0000${b.documentId}`,
      ),
    ),
  );
  const newBindingsCanon = canonicalJson(
    [...newM.bindings].sort((a, b) =>
      lexical(
        `${a.claimPath}\u0000${a.documentId}`,
        `${b.claimPath}\u0000${b.documentId}`,
      ),
    ),
  );
  const sourceBindingsChanged = oldBindingsCanon !== newBindingsCanon;

  const manifestDigestDiffers =
    oldManifestResult.manifestDigest !== undefined &&
    newManifestResult.manifestDigest !== undefined &&
    oldManifestResult.manifestDigest !== newManifestResult.manifestDigest;
  const provenanceChanged =
    sourceDocumentsChanged || sourceBindingsChanged || manifestDigestDiffers;
  const anySpecChanged = semanticSpecChanged || oldSpecDigest !== newSpecDigest;
  const relation: ProvenanceComparisonSummary['relation'] = !anySpecChanged
    ? !provenanceChanged
      ? 'IDENTICAL'
      : 'SAME_SPEC_DIFFERENT_PROVENANCE'
    : !semanticSpecChanged
      ? !provenanceChanged
        ? 'IDENTICAL'
        : 'SAME_SPEC_DIFFERENT_PROVENANCE'
      : !provenanceChanged
        ? 'DIFFERENT_SPEC_SAME_SOURCE'
        : 'DIFFERENT_SPEC_CHANGED_BINDINGS';

  return {
    provided: true,
    provenanceChanged,
    relation,
    ...(oldManifestResult.manifestDigest
      ? { oldManifestDigest: oldManifestResult.manifestDigest }
      : {}),
    ...(newManifestResult.manifestDigest
      ? { newManifestDigest: newManifestResult.manifestDigest }
      : {}),
    sourceDocumentsChanged,
    sourceBindingsChanged,
    note:
      relation === 'SAME_SPEC_DIFFERENT_PROVENANCE'
        ? 'ClaimSpec semantic rules are unchanged; only source provenance or metadata differs.'
        : 'Associated bindings map changed ClaimSpec paths to source documents without implying legal causation.',
  };
}

function buildDocumentSummaryMap(
  manifest: ProvenanceManifestV1,
): Map<string, ProvenanceDocumentSummary> {
  return new Map(
    manifest.documents.map((doc) => [
      doc.id,
      {
        id: doc.id,
        title: doc.title,
        ...(doc.version !== undefined ? { version: doc.version } : {}),
        verificationMode: doc.verificationMode,
        ...(doc.localPath !== undefined ? { localPath: doc.localPath } : {}),
        ...(doc.sourceUri !== undefined ? { sourceUri: doc.sourceUri } : {}),
        ...(doc.contentDigest !== undefined
          ? { contentDigest: doc.contentDigest }
          : {}),
      },
    ]),
  );
}

function buildProvenanceAttribution(
  relevantChanges: readonly StructuralDeltaEntry[],
  oldManifest: ProvenanceManifestV1,
  newManifest: ProvenanceManifestV1,
): ProvenanceBindingPair[] {
  const oldDocs = buildDocumentSummaryMap(oldManifest);
  const newDocs = buildDocumentSummaryMap(newManifest);
  return relevantChanges.map((delta) => {
    const oldLookup = delta.oldPath ?? delta.path;
    const newLookup = delta.newPath ?? delta.path;
    const associatedOldBindings = oldManifest.bindings.filter(
      (b) =>
        b.claimPath === oldLookup || b.claimPath.startsWith(`${oldLookup}/`),
    );
    const associatedNewBindings = newManifest.bindings.filter(
      (b) =>
        b.claimPath === newLookup || b.claimPath.startsWith(`${newLookup}/`),
    );
    return {
      claimPath: delta.path,
      ...(delta.oldPath !== undefined ? { oldPath: delta.oldPath } : {}),
      ...(delta.newPath !== undefined ? { newPath: delta.newPath } : {}),
      category: delta.category,
      associatedOldBindings,
      associatedNewBindings,
      associatedSourceBindings: {
        old: associatedOldBindings.map((binding) => {
          const document = oldDocs.get(binding.documentId);
          return {
            binding,
            ...(document !== undefined ? { document } : {}),
          };
        }),
        new: associatedNewBindings.map((binding) => {
          const document = newDocs.get(binding.documentId);
          return {
            binding,
            ...(document !== undefined ? { document } : {}),
          };
        }),
      },
    };
  });
}

function unsupportedVersionReason(input: unknown): string | undefined {
  if (!isPlainObject(input)) return undefined;
  const ver = input.schemaVersion;
  if (typeof ver === 'string' && ver !== SCHEMA_VERSION) {
    return `Unsupported ClaimSpec schemaVersion "${ver}"; ClaimLint Impact currently supports only schemaVersion "${SCHEMA_VERSION}"`;
  }
  return undefined;
}

export function analyzeImpact(
  oldInput: unknown,
  newInput: unknown,
  options: AnalyzeImpactOptions = {},
): ImpactAnalysisReport {
  const deep = Boolean(options.deep);
  const seed = options.seed ?? DEFAULT_IMPACT_SEED;
  const runsRequested =
    options.runs ?? (deep ? DEFAULT_DEEP_IMPACT_RUNS : DEFAULT_IMPACT_RUNS);
  const statefulRunsRequested =
    options.statefulRuns ??
    (deep
      ? DEFAULT_DEEP_STATEFUL_RUNS
      : options.stateful
        ? DEFAULT_EXTENDED_STATEFUL_RUNS
        : DEFAULT_STATEFUL_RUNS);
  const searchProfile: 'default' | 'deep' = deep ? 'deep' : 'default';
  const maxCommandSteps = deep || options.stateful ? 10 : 6;

  const baseCoverage: ImpactCoverageStats = {
    directedSnapshotProbes: 0,
    generatedSnapshotRuns: 0,
    statefulRuns: 0,
    statefulCheckpointsEvaluated: 0,
    exercisedCategories: [],
  };

  if (
    !Number.isSafeInteger(runsRequested) ||
    runsRequested < 1 ||
    runsRequested > 50000 ||
    !Number.isSafeInteger(statefulRunsRequested) ||
    statefulRunsRequested < 0 ||
    statefulRunsRequested > 10000 ||
    !Number.isInteger(seed) ||
    seed < -2147483648 ||
    seed > 2147483647
  ) {
    return {
      formatVersion: IMPACT_FORMAT_VERSION,
      status: 'INVALID_COMPARISON',
      identicalCanonicalSpec: false,
      identicalSemanticProjection: false,
      seed,
      searchProfile,
      runsRequested,
      statefulRunsRequested,
      issues: [
        {
          side: 'options',
          code: 'IMPACT_INVALID_OPTIONS',
          path: 'options',
          message:
            'runs must be integer in [1, 50000], statefulRuns in [0, 10000], and seed must be a 32-bit integer',
        },
      ],
      structuralDelta: [],
      cosmeticChanges: [],
      provenanceSummary: {
        provided: false,
        provenanceChanged: false,
        sourceDocumentsChanged: false,
        sourceBindingsChanged: false,
        note: 'Not evaluated due to invalid options.',
      },
      coverage: baseCoverage,
      disclaimer:
        'NO_DIFFERENCE_FOUND_IN_SEARCH reflects bounded search coverage only and is not a formal proof of semantic equivalence.',
    };
  }

  const oldUnsupported = unsupportedVersionReason(oldInput);
  const newUnsupported = unsupportedVersionReason(newInput);
  if (oldUnsupported || newUnsupported) {
    const issues: NonNullable<ImpactAnalysisReport['issues']> = [];
    if (oldUnsupported) {
      issues.push({
        side: 'old',
        code: 'UNSUPPORTED_COMPARISON',
        path: '/schemaVersion',
        message: oldUnsupported,
      });
    }
    if (newUnsupported) {
      issues.push({
        side: 'new',
        code: 'UNSUPPORTED_COMPARISON',
        path: '/schemaVersion',
        message: newUnsupported,
      });
    }
    return {
      formatVersion: IMPACT_FORMAT_VERSION,
      status: 'UNSUPPORTED_COMPARISON',
      identicalCanonicalSpec: false,
      identicalSemanticProjection: false,
      seed,
      searchProfile,
      runsRequested,
      statefulRunsRequested,
      issues,
      structuralDelta: [],
      cosmeticChanges: [],
      provenanceSummary: {
        provided: false,
        provenanceChanged: false,
        sourceDocumentsChanged: false,
        sourceBindingsChanged: false,
        note: 'Unsupported ClaimSpec schemaVersion comparison.',
      },
      coverage: baseCoverage,
      disclaimer:
        'NO_DIFFERENCE_FOUND_IN_SEARCH reflects bounded search coverage only and is not a formal proof of semantic equivalence.',
    };
  }

  const oldVal = validateClaim(oldInput);
  const newVal = validateClaim(newInput);
  if (!oldVal.valid || !newVal.valid) {
    const issues: NonNullable<ImpactAnalysisReport['issues']> = [
      ...(oldVal.valid
        ? []
        : oldVal.issues.map((i) => ({
            side: 'old' as const,
            code: i.code,
            path: i.path,
            message: i.message,
          }))),
      ...(newVal.valid
        ? []
        : newVal.issues.map((i) => ({
            side: 'new' as const,
            code: i.code,
            path: i.path,
            message: i.message,
          }))),
    ];
    return {
      formatVersion: IMPACT_FORMAT_VERSION,
      status: 'INVALID_COMPARISON',
      identicalCanonicalSpec: false,
      identicalSemanticProjection: false,
      seed,
      searchProfile,
      runsRequested,
      statefulRunsRequested,
      issues,
      structuralDelta: [],
      cosmeticChanges: [],
      provenanceSummary: {
        provided: false,
        provenanceChanged: false,
        sourceDocumentsChanged: false,
        sourceBindingsChanged: false,
        note: 'Validation failed on input ClaimSpec.',
      },
      coverage: baseCoverage,
      disclaimer:
        'NO_DIFFERENCE_FOUND_IN_SEARCH reflects bounded search coverage only and is not a formal proof of semantic equivalence.',
    };
  }

  const oldSpec = oldVal.spec;
  const newSpec = newVal.spec;
  const oldSpecDigest = digestClaimSpec(oldSpec);
  const newSpecDigest = digestClaimSpec(newSpec);
  const identicalSemanticProjection =
    digestSemanticProjection(oldSpec) === digestSemanticProjection(newSpec);

  const hasProvPair =
    options.oldProvenance !== undefined || options.newProvenance !== undefined;
  let oldProvCheck: ReturnType<typeof validateProvenanceManifest> | undefined;
  let newProvCheck: ReturnType<typeof validateProvenanceManifest> | undefined;
  if (hasProvPair) {
    if (
      options.oldProvenance === undefined ||
      options.newProvenance === undefined
    ) {
      return {
        formatVersion: IMPACT_FORMAT_VERSION,
        status: 'INVALID_COMPARISON',
        oldSpecDigest,
        newSpecDigest,
        identicalCanonicalSpec: oldSpecDigest === newSpecDigest,
        identicalSemanticProjection,
        seed,
        searchProfile,
        runsRequested,
        statefulRunsRequested,
        issues: [
          {
            side: 'provenance',
            code: 'IMPACT_PROVENANCE_PAIR_REQUIRED',
            path: 'provenance',
            message:
              'Both oldProvenance and newProvenance must be supplied together.',
          },
        ],
        structuralDelta: [],
        cosmeticChanges: [],
        provenanceSummary: {
          provided: false,
          provenanceChanged: false,
          sourceDocumentsChanged: false,
          sourceBindingsChanged: false,
          note: 'Both provenance manifests must be supplied together.',
        },
        coverage: baseCoverage,
        disclaimer:
          'NO_DIFFERENCE_FOUND_IN_SEARCH reflects bounded search coverage only and is not a formal proof of semantic equivalence.',
      };
    }
    const provOpts =
      options.rootDir !== undefined ? { rootDir: options.rootDir } : {};
    oldProvCheck = validateProvenanceManifest(
      oldInput,
      options.oldProvenance,
      provOpts,
    );
    newProvCheck = validateProvenanceManifest(
      newInput,
      options.newProvenance,
      provOpts,
    );
    if (!oldProvCheck.valid || !newProvCheck.valid) {
      const formatIssues = (
        side: 'provenance',
        list: readonly ProvenanceIssue[],
      ) =>
        list.map((issue) => ({
          side,
          code: issue.code,
          path: issue.path,
          message: issue.message,
        }));
      return {
        formatVersion: IMPACT_FORMAT_VERSION,
        status: 'INVALID_COMPARISON',
        oldSpecDigest,
        newSpecDigest,
        identicalCanonicalSpec: oldSpecDigest === newSpecDigest,
        identicalSemanticProjection,
        seed,
        searchProfile,
        runsRequested,
        statefulRunsRequested,
        issues: [
          ...formatIssues('provenance', oldProvCheck.issues),
          ...formatIssues('provenance', newProvCheck.issues),
        ],
        structuralDelta: [],
        cosmeticChanges: [],
        provenanceSummary: {
          provided: true,
          provenanceChanged: false,
          sourceDocumentsChanged: false,
          sourceBindingsChanged: false,
          note: 'Supplied provenance manifest failed validation.',
        },
        coverage: baseCoverage,
        disclaimer:
          'NO_DIFFERENCE_FOUND_IN_SEARCH reflects bounded search coverage only and is not a formal proof of semantic equivalence.',
      };
    }
  }

  // Use raw validated specs for structural paths (keeps indices aligned with provenance bindings),
  // while comparing canonical digest and semantic projection cleanly.
  const { structuralDelta, cosmeticChanges } = computeStructuralDelta(
    oldSpec,
    newSpec,
  );
  if (identicalSemanticProjection !== (structuralDelta.length === 0)) {
    throw new Error(
      'Internal invariant violation: semantic projection equality disagrees with structuralDelta emptiness',
    );
  }

  const provenanceSummary = summarizeProvenanceComparison(
    oldSpecDigest,
    newSpecDigest,
    options.oldProvenance,
    options.newProvenance,
    oldProvCheck,
    newProvCheck,
    !identicalSemanticProjection,
  );

  if (identicalSemanticProjection) {
    return {
      formatVersion: IMPACT_FORMAT_VERSION,
      status: 'NO_SEMANTIC_SPEC_CHANGE',
      oldSpecDigest,
      newSpecDigest,
      identicalCanonicalSpec: oldSpecDigest === newSpecDigest,
      identicalSemanticProjection: true,
      seed,
      searchProfile,
      runsRequested: 0,
      statefulRunsRequested: 0,
      structuralDelta: [],
      cosmeticChanges,
      provenanceSummary,
      coverage: {
        directedSnapshotProbes: 0,
        generatedSnapshotRuns: 0,
        statefulRuns: 0,
        statefulCheckpointsEvaluated: 0,
        exercisedCategories: ['semantic-projection-identity'],
      },
      disclaimer:
        oldSpecDigest === newSpecDigest
          ? 'NO_SEMANTIC_SPEC_CHANGE: canonical ClaimSpecV1 semantics are byte-for-byte identical.'
          : 'NO_SEMANTIC_SPEC_CHANGE: normalized resolver-relevant ClaimSpecV1 projection is identical; only non-semantic metadata or canonical array order changed.',
    };
  }

  const universe = buildComparisonUniverse(oldSpec, newSpec);
  const categories = new Set<string>(structuralDelta.map((d) => d.category));
  let directedSnapshotProbes = 0;
  let generatedSnapshotRuns = 0;
  let statefulRuns = 0;
  let statefulCheckpointsEvaluated = 0;

  let found:
    { mode: ImpactWitnessV1['searchMode']; history: SharedHistory } | undefined;

  const preferStatefulFirst =
    Boolean(options.stateful) ||
    structuralDelta.some(
      (d) =>
        d.category === 'CORRECTION_POLICY_CHANGE' ||
        d.category === 'LATE_PUBLICATION_POLICY_CHANGE' ||
        d.category === 'TIMING_CHANGE' ||
        d.category === 'SOURCE_REPLACEMENT_POLICY_CHANGE' ||
        d.category === 'SOURCE_REPLACEMENT_CHANGE',
    );

  const runStatefulPhase = () => {
    const directedSeqs = buildDirectedStatefulSequences(
      oldSpec,
      newSpec,
      universe,
    );
    for (const seq of directedSeqs) {
      for (let prefixLen = 1; prefixLen <= seq.length; prefixLen++) {
        const prefix = seq.slice(0, prefixLen);
        const materialized = materializeCommandSteps(universe, prefix);
        if (!materialized) continue;
        statefulCheckpointsEvaluated += 1;
        if (evaluateBoth(oldSpec, newSpec, materialized).diverges) {
          found = { mode: 'stateful', history: materialized };
          return;
        }
      }
    }

    const rng = new SeededRng(seed ^ 0x51a7ef01);
    for (let r = 0; r < statefulRunsRequested; r++) {
      statefulRuns += 1;
      const seq = generateStatefulSequence(rng, universe, maxCommandSteps);
      for (let prefixLen = 1; prefixLen <= seq.length; prefixLen++) {
        const prefix = seq.slice(0, prefixLen);
        const materialized = materializeCommandSteps(universe, prefix);
        if (!materialized) continue;
        statefulCheckpointsEvaluated += 1;
        if (evaluateBoth(oldSpec, newSpec, materialized).diverges) {
          found = { mode: 'stateful', history: materialized };
          return;
        }
      }
    }
  };

  const runSnapshotPhase = () => {
    const directed = buildDirectedHistories(oldSpec, newSpec, universe);
    for (const history of directed) {
      directedSnapshotProbes += 1;
      if (evaluateBoth(oldSpec, newSpec, history).diverges) {
        found = { mode: 'directed-snapshot', history };
        return;
      }
    }

    const rng = new SeededRng(seed);
    for (let i = 0; i < runsRequested; i++) {
      generatedSnapshotRuns += 1;
      const history = generateRandomSnapshotHistory(rng, universe);
      if (evaluateBoth(oldSpec, newSpec, history).diverges) {
        found = { mode: 'snapshot', history };
        return;
      }
    }
  };

  if (preferStatefulFirst) {
    runStatefulPhase();
    if (!found) runSnapshotPhase();
  } else {
    runSnapshotPhase();
    if (!found) runStatefulPhase();
  }

  const coverage: ImpactCoverageStats = {
    directedSnapshotProbes,
    generatedSnapshotRuns,
    statefulRuns,
    statefulCheckpointsEvaluated,
    exercisedCategories: [...categories].sort(lexical),
  };

  if (!found) {
    return {
      formatVersion: IMPACT_FORMAT_VERSION,
      status: 'NO_DIFFERENCE_FOUND_IN_SEARCH',
      oldSpecDigest,
      newSpecDigest,
      identicalCanonicalSpec: false,
      identicalSemanticProjection: false,
      seed,
      searchProfile,
      runsRequested,
      statefulRunsRequested,
      structuralDelta,
      cosmeticChanges,
      provenanceSummary,
      coverage,
      disclaimer:
        'NO_DIFFERENCE_FOUND_IN_SEARCH reflects bounded search coverage only and is not a formal proof of semantic equivalence.',
    };
  }

  const shrunk = shrinkWitnessHistory(
    oldSpec,
    newSpec,
    found.history,
    universe,
  );
  const replayed = evaluateBoth(oldSpec, newSpec, shrunk.history);
  if (!replayed.diverges) {
    throw new Error(
      'Internal shrink invariant violation: shrunk witness lost divergence',
    );
  }
  const { primaryImpact, impactClasses } = classifyImpact(
    replayed.oldSem,
    replayed.newSem,
    shrunk.history,
    oldSpec,
    newSpec,
  );
  const deltaReduction = reduceRelevantDeltas(
    oldSpec,
    newSpec,
    structuralDelta,
    shrunk.history,
    replayed.newSem,
  );

  const witness: ImpactWitnessV1 = {
    formatVersion: IMPACT_FORMAT_VERSION,
    oldSpecDigest,
    newSpecDigest,
    seed,
    searchProfile,
    searchMode: found.mode,
    structuralDelta,
    history: shrunk.history,
    oldResult: replayed.oldSem,
    newResult: replayed.newSem,
    primaryImpact,
    impactClasses,
    shrink: shrunk.shrink,
    deltaReduction,
    ...(options.oldProvenance && options.newProvenance
      ? {
          provenanceAttribution: buildProvenanceAttribution(
            [
              ...deltaReduction.relevantForThisWitness,
              ...deltaReduction.undetermined,
            ],
            options.oldProvenance as ProvenanceManifestV1,
            options.newProvenance as ProvenanceManifestV1,
          ),
        }
      : {}),
    referenceVerification: {
      verified: false,
      mode: 'typescript-only',
    },
  };

  return {
    formatVersion: IMPACT_FORMAT_VERSION,
    status: 'DIFFERENCE_FOUND',
    oldSpecDigest,
    newSpecDigest,
    identicalCanonicalSpec: false,
    identicalSemanticProjection: false,
    seed,
    searchProfile,
    runsRequested,
    statefulRunsRequested,
    structuralDelta,
    cosmeticChanges,
    provenanceSummary,
    coverage,
    witness,
    disclaimer:
      'Witness confirms behavioral divergence on the captured history; provenance associations do not imply legal causation.',
  };
}

export function replayImpactWitness(
  witnessInput: unknown,
  oldInput: unknown,
  newInput: unknown,
): ReplayWitnessResult {
  const failures: string[] = [];
  if (
    !isPlainObject(witnessInput) ||
    witnessInput.formatVersion !== IMPACT_FORMAT_VERSION ||
    typeof witnessInput.oldSpecDigest !== 'string' ||
    typeof witnessInput.newSpecDigest !== 'string' ||
    !isPlainObject(witnessInput.oldResult) ||
    !isPlainObject(witnessInput.newResult) ||
    typeof witnessInput.primaryImpact !== 'string' ||
    !Array.isArray(witnessInput.impactClasses) ||
    (witnessInput.provenanceAttribution !== undefined &&
      !Array.isArray(witnessInput.provenanceAttribution))
  ) {
    return {
      valid: false,
      status: 'INVALID_WITNESS',
      failures: [
        'Witness must be an ImpactWitnessV1 object with formatVersion "1.0" and required result, digest, and impact classification fields',
      ],
    };
  }

  const oldVal = validateClaim(oldInput);
  const newVal = validateClaim(newInput);
  if (!oldVal.valid || !newVal.valid) {
    return {
      valid: false,
      status: 'INVALID_SPEC',
      failures: [
        ...(oldVal.valid
          ? []
          : oldVal.issues.map((i) => `OLD ${i.path}: ${i.message}`)),
        ...(newVal.valid
          ? []
          : newVal.issues.map((i) => `NEW ${i.path}: ${i.message}`)),
      ],
    };
  }

  const oldSpec = oldVal.spec;
  const newSpec = newVal.spec;
  const oldSpecDigest = digestClaimSpec(oldSpec);
  const newSpecDigest = digestClaimSpec(newSpec);

  if (witnessInput.oldSpecDigest !== oldSpecDigest) {
    failures.push(
      `oldSpecDigest mismatch: witness expected ${String(witnessInput.oldSpecDigest)}, got ${oldSpecDigest}`,
    );
  }
  if (witnessInput.newSpecDigest !== newSpecDigest) {
    failures.push(
      `newSpecDigest mismatch: witness expected ${String(witnessInput.newSpecDigest)}, got ${newSpecDigest}`,
    );
  }

  const historyRaw = witnessInput.history;
  if (!isPlainObject(historyRaw)) {
    return {
      valid: false,
      status: 'INVALID_WITNESS',
      oldSpecDigest,
      newSpecDigest,
      failures: [...failures, 'Witness history must be an object'],
    };
  }
  const ev = EvidenceSetSchema.safeParse(historyRaw.evidence);
  const ctx = EvaluationContextSchema.safeParse(historyRaw.context);
  if (!ev.success || !ctx.success) {
    return {
      valid: false,
      status: 'INVALID_WITNESS',
      oldSpecDigest,
      newSpecDigest,
      failures: [
        ...failures,
        'Witness history failed EvidenceSet or EvaluationContext validation',
      ],
    };
  }
  if (
    ctx.data.settlementAttemptAt &&
    compareTime(ctx.data.settlementAttemptAt, ctx.data.asOf) > 0
  ) {
    return {
      valid: false,
      status: 'INVALID_WITNESS',
      oldSpecDigest,
      newSpecDigest,
      failures: [...failures, 'Witness history has settlementAttemptAt > asOf'],
    };
  }

  const replayed = evaluateBoth(oldSpec, newSpec, {
    evidence: ev.data,
    context: ctx.data,
  });
  if (!replayed.diverges) {
    failures.push(
      'Supplied OLD and NEW specs do not diverge on witness history',
    );
  }
  if (
    canonicalJson(replayed.oldSem) !== canonicalJson(witnessInput.oldResult)
  ) {
    failures.push('Replayed oldResult does not match witness.oldResult');
  }
  if (
    canonicalJson(replayed.newSem) !== canonicalJson(witnessInput.newResult)
  ) {
    failures.push('Replayed newResult does not match witness.newResult');
  }

  const classified = classifyImpact(
    replayed.oldSem,
    replayed.newSem,
    { evidence: ev.data, context: ctx.data },
    oldSpec,
    newSpec,
  );
  if (
    witnessInput.primaryImpact !== classified.primaryImpact ||
    canonicalJson(witnessInput.impactClasses) !==
      canonicalJson(classified.impactClasses)
  ) {
    failures.push('Replayed impact classification does not match witness');
  }

  if (failures.length > 0) {
    return {
      valid: false,
      status: 'REPLAY_MISMATCH',
      oldSpecDigest,
      newSpecDigest,
      replayedOldResult: replayed.oldSem,
      replayedNewResult: replayed.newSem,
      primaryImpact: classified.primaryImpact,
      impactClasses: classified.impactClasses,
      failures,
    };
  }

  return {
    valid: true,
    status: 'REPLAY_CONFIRMED',
    oldSpecDigest,
    newSpecDigest,
    replayedOldResult: replayed.oldSem,
    replayedNewResult: replayed.newSem,
    primaryImpact: classified.primaryImpact,
    impactClasses: classified.impactClasses,
    failures: [],
  };
}

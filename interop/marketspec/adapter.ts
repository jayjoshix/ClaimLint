import { createHash } from 'node:crypto';
import { Temporal } from '@js-temporal/polyfill';
import { canonicalJson } from '../../src/canonical.js';
import { checkClaim, type CheckReport } from '../../src/check.js';
import { digestClaimSpec } from '../../src/identity.js';
import {
  type ClaimSpecV1,
  type EvidenceObservation,
  type EvidenceSet,
  type ResolutionResult,
} from '../../src/model.js';
import { resolve } from '../../src/resolver.js';
import { compareTime, instant } from '../../src/time.js';
import { validateClaim } from '../../src/validation.js';
import {
  PROVENANCE_VERSION,
  validateProvenanceManifest,
  type ProvenanceBinding,
  type ProvenanceManifestV1,
} from '../../src/provenance.js';

export const MARKETSPEC_UPSTREAM_REPO = 'https://github.com/sangtrx/marketspec';
export const MARKETSPEC_UPSTREAM_REVISION =
  '40c82f85b6a461f6b9f9c6478ce207921bd666d3';
export const MARKETSPEC_SCHEMA_VERSION = '0.1' as const;
export const MARKETSPEC_ADAPTER_VERSION = '0.1.0' as const;

export type MarketSpecAdapterErrorCode =
  | 'INVALID_MARKETSPEC_SHAPE'
  | 'UNSUPPORTED_SCHEMA_VERSION'
  | 'UNSUPPORTED_OPERATOR'
  | 'UNSUPPORTED_TIE_BEHAVIOR'
  | 'UNSUPPORTED_AGGREGATION'
  | 'UNSUPPORTED_SAMPLING'
  | 'UNSUPPORTED_REVISION_POLICY'
  | 'UNSUPPORTED_FALLBACK'
  | 'UNSUPPORTED_OUTCOMES'
  | 'INVALID_WINDOW'
  | 'INVALID_TIMEZONE'
  | 'INVALID_TIMESTAMP'
  | 'INVALID_DECIMAL'
  | 'UNSUPPORTED_IDENTIFIER'
  | 'INVALID_EVIDENCE'
  | 'UNSUPPORTED_MULTI_TIMESTAMP_SERIES';

export class MarketSpecAdapterError extends Error {
  readonly code: MarketSpecAdapterErrorCode;
  readonly path: string;

  constructor(
    code: MarketSpecAdapterErrorCode,
    errorPath: string,
    message: string,
  ) {
    super(`${code} at ${errorPath}: ${message}`);
    this.name = 'MarketSpecAdapterError';
    this.code = code;
    this.path = errorPath;
  }
}

export interface MarketSpecContract {
  schema_version: '0.1';
  market_id: string;
  event_id: string;
  predicate: {
    operator: 'above' | 'below';
    threshold: string;
  };
  window: {
    start: string;
    end: string;
    timezone: string;
  };
  source: {
    id: string;
    field: string;
  };
  aggregation: 'last' | 'min' | 'max' | 'mean';
  sampling: 'all' | 'latest';
  revision_policy: 'final_only' | 'latest';
  tie_behavior: 'yes' | 'no' | 'insufficient';
  fallback: 'unknown' | 'invalid';
  outcomes: {
    yes: string;
    no: string;
    unknown: string;
    invalid: string;
  };
}

export interface MarketSpecEvidenceRecord {
  source_id: string;
  field: string;
  observed_at: string;
  value: string | number;
  final: boolean;
  revision: number;
}

export interface AdaptedMarketSpecContract {
  contract: MarketSpecContract;
  sourceDigest: string;
  claimSpec: ClaimSpecV1;
  claimSpecDigest: string;
  provenanceManifest: ProvenanceManifestV1;
}

export interface AdaptedMarketSpecEvidence {
  evidenceDigest: string;
  evidenceSet: EvidenceSet;
  admittedObservedAtUtc?: string;
}

export type MarketSpecOutcomeStatus = 'yes' | 'no' | 'unknown' | 'invalid';

export interface EquivalenceReport {
  equivalent: boolean;
  expectedOutcome: 'YES' | 'NO' | 'UNDEFINED';
  claimLintStatus: ResolutionResult['status'];
  claimLintReasonCodes: string[];
  failures: string[];
}

const CLAIMLINT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const CONTRACT_DECIMAL_RE = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/;
const EVIDENCE_DECIMAL_RE = /^-?(?:\d+(?:\.\d*)?|\.\d+)$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertExactKeys(
  obj: Record<string, unknown>,
  requiredKeys: readonly string[],
  errorPath: string,
): void {
  const actual = new Set(Object.keys(obj));
  const expected = new Set(requiredKeys);
  const missing = requiredKeys.filter((key) => !actual.has(key));
  const extra = [...actual].filter((key) => !expected.has(key));
  if (missing.length > 0 || extra.length > 0) {
    throw new MarketSpecAdapterError(
      'INVALID_MARKETSPEC_SHAPE',
      errorPath,
      `Key mismatch (missing: [${missing.join(', ')}], unexpected: [${extra.join(', ')}])`,
    );
  }
}

function nonEmptyString(
  value: unknown,
  errorPath: string,
  code: MarketSpecAdapterErrorCode = 'INVALID_MARKETSPEC_SHAPE',
): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new MarketSpecAdapterError(
      code,
      errorPath,
      'Expected non-empty string',
    );
  }
  return value;
}

function assertClaimLintIdentifier(value: string, errorPath: string): string {
  if (
    value.length === 0 ||
    value.length > 128 ||
    !CLAIMLINT_ID_RE.test(value)
  ) {
    throw new MarketSpecAdapterError(
      'UNSUPPORTED_IDENTIFIER',
      errorPath,
      `Identifier "${value}" violates ClaimLint V1 ID constraints (max 128 chars matching ${CLAIMLINT_ID_RE.source})`,
    );
  }
  return value;
}

function canonicalizeDecimalString(
  rawInput: unknown,
  errorPath: string,
  allowInteger: boolean,
): string {
  let raw: string;
  if (typeof rawInput === 'number') {
    if (!allowInteger || !Number.isSafeInteger(rawInput)) {
      throw new MarketSpecAdapterError(
        'INVALID_DECIMAL',
        errorPath,
        'Binary floating-point settlement values are forbidden',
      );
    }
    raw = String(rawInput);
  } else if (typeof rawInput === 'string') {
    raw = rawInput;
  } else {
    throw new MarketSpecAdapterError(
      'INVALID_DECIMAL',
      errorPath,
      'Expected canonical decimal string',
    );
  }

  const pattern = allowInteger ? EVIDENCE_DECIMAL_RE : CONTRACT_DECIMAL_RE;
  if (!pattern.test(raw)) {
    throw new MarketSpecAdapterError(
      'INVALID_DECIMAL',
      errorPath,
      `Invalid decimal value "${raw}"`,
    );
  }

  const negative = raw.startsWith('-');
  const unsigned = negative ? raw.slice(1) : raw;
  const [intRaw = '0', fracRaw = ''] = unsigned.split('.');
  const intNorm = intRaw.replace(/^0+/, '') || '0';
  const fracNorm = fracRaw.replace(/0+$/, '');
  const magnitude = fracNorm.length > 0 ? `${intNorm}.${fracNorm}` : intNorm;
  const normalized =
    magnitude === '0' ? '0' : negative ? `-${magnitude}` : magnitude;
  if (normalized.length > 128) {
    throw new MarketSpecAdapterError(
      'INVALID_DECIMAL',
      errorPath,
      `Normalized decimal exceeds ClaimLint 128-char bound (${normalized.length} chars)`,
    );
  }
  return normalized;
}

function parseMarketSpecTimestamp(
  rawInput: unknown,
  errorPath: string,
): {
  instant: string;
  utcMicros: string;
} {
  const raw = nonEmptyString(rawInput, errorPath, 'INVALID_TIMESTAMP');
  let instantIso: string;
  try {
    instantIso = instant(raw);
  } catch (error) {
    throw new MarketSpecAdapterError(
      'INVALID_TIMESTAMP',
      errorPath,
      error instanceof Error
        ? error.message
        : `Invalid explicit-offset ISO-8601 timestamp "${raw}"`,
    );
  }
  const parsed = Temporal.Instant.from(instantIso);
  const zoned = parsed.toZonedDateTimeISO('UTC');
  const nsRemainder = zoned.nanosecond % 1000;
  if (nsRemainder !== 0) {
    throw new MarketSpecAdapterError(
      'INVALID_TIMESTAMP',
      errorPath,
      `Sub-microsecond precision "${raw}" exceeds MarketSpec v0.1 microsecond canonicalization`,
    );
  }
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const micros = zoned.millisecond * 1000 + zoned.microsecond;
  const utcMicros =
    `${String(zoned.year).padStart(4, '0')}-${pad2(zoned.month)}-${pad2(zoned.day)}` +
    `T${pad2(zoned.hour)}:${pad2(zoned.minute)}:${pad2(zoned.second)}.${String(micros).padStart(6, '0')}Z`;
  return { instant: instantIso, utcMicros };
}

function assertIanaTimezone(rawInput: unknown, errorPath: string): string {
  const tz = nonEmptyString(rawInput, errorPath, 'INVALID_TIMEZONE');
  if (/^[+-]\d{2}:?\d{2}$/.test(tz)) {
    throw new MarketSpecAdapterError(
      'INVALID_TIMEZONE',
      errorPath,
      `Expected IANA timezone name, got fixed numeric offset "${tz}"`,
    );
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
  } catch {
    throw new MarketSpecAdapterError(
      'INVALID_TIMEZONE',
      errorPath,
      `Unknown IANA timezone "${tz}"`,
    );
  }
  return tz;
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function computeMarketSpecContractDigest(
  contract: MarketSpecContract,
): string {
  const start = parseMarketSpecTimestamp(
    contract.window.start,
    '$.window.start',
  );
  const end = parseMarketSpecTimestamp(contract.window.end, '$.window.end');
  const canonicalPayload = {
    aggregation: contract.aggregation,
    event_id: contract.event_id,
    fallback: contract.fallback,
    market_id: contract.market_id,
    outcomes: {
      invalid: contract.outcomes.invalid,
      no: contract.outcomes.no,
      unknown: contract.outcomes.unknown,
      yes: contract.outcomes.yes,
    },
    predicate: {
      operator: contract.predicate.operator,
      threshold: canonicalizeDecimalString(
        contract.predicate.threshold,
        '$.predicate.threshold',
        false,
      ),
    },
    revision_policy: contract.revision_policy,
    sampling: contract.sampling,
    schema_version: contract.schema_version,
    source: {
      field: contract.source.field,
      id: contract.source.id,
    },
    tie_behavior: contract.tie_behavior,
    window: {
      end: end.utcMicros,
      start: start.utcMicros,
      timezone: contract.window.timezone,
    },
  };
  return sha256Hex(canonicalJson(canonicalPayload));
}

export function computeMarketSpecEvidenceDigest(
  evidence: readonly MarketSpecEvidenceRecord[],
): string {
  const normalized = evidence
    .map((item, i) => ({
      field: item.field,
      final: item.final,
      observed_at: parseMarketSpecTimestamp(
        item.observed_at,
        `$.evidence[${i}].observed_at`,
      ).utcMicros,
      revision: item.revision,
      source_id: item.source_id,
      value: canonicalizeDecimalString(
        item.value,
        `$.evidence[${i}].value`,
        true,
      ),
    }))
    .sort((a, b) => {
      if (a.source_id !== b.source_id)
        return a.source_id < b.source_id ? -1 : 1;
      if (a.field !== b.field) return a.field < b.field ? -1 : 1;
      if (a.observed_at !== b.observed_at)
        return a.observed_at < b.observed_at ? -1 : 1;
      if (a.revision !== b.revision) return a.revision - b.revision;
      if (a.value !== b.value) return a.value < b.value ? -1 : 1;
      return a.final === b.final ? 0 : a.final ? 1 : -1;
    });
  return sha256Hex(canonicalJson(normalized));
}

export function parseMarketSpecContractForInterop(raw: unknown): {
  contract: MarketSpecContract;
  thresholdCanonical: string;
  windowStart: { instant: string; utcMicros: string };
  windowEnd: { instant: string; utcMicros: string };
} {
  if (!isPlainObject(raw)) {
    throw new MarketSpecAdapterError(
      'INVALID_MARKETSPEC_SHAPE',
      '$',
      'MarketSpec contract must be a JSON object',
    );
  }
  assertExactKeys(
    raw,
    [
      'schema_version',
      'market_id',
      'event_id',
      'predicate',
      'window',
      'source',
      'aggregation',
      'sampling',
      'revision_policy',
      'tie_behavior',
      'fallback',
      'outcomes',
    ],
    '$',
  );

  if (raw.schema_version !== MARKETSPEC_SCHEMA_VERSION) {
    throw new MarketSpecAdapterError(
      'UNSUPPORTED_SCHEMA_VERSION',
      '$.schema_version',
      `Only schema_version "${MARKETSPEC_SCHEMA_VERSION}" is supported, got ${JSON.stringify(raw.schema_version)}`,
    );
  }

  const marketId = assertClaimLintIdentifier(
    nonEmptyString(raw.market_id, '$.market_id'),
    '$.market_id',
  );
  const eventId = assertClaimLintIdentifier(
    nonEmptyString(raw.event_id, '$.event_id'),
    '$.event_id',
  );

  if (!isPlainObject(raw.predicate)) {
    throw new MarketSpecAdapterError(
      'INVALID_MARKETSPEC_SHAPE',
      '$.predicate',
      'Expected object',
    );
  }
  assertExactKeys(raw.predicate, ['operator', 'threshold'], '$.predicate');
  const operator = raw.predicate.operator;
  if (operator !== 'above' && operator !== 'below') {
    throw new MarketSpecAdapterError(
      'UNSUPPORTED_OPERATOR',
      '$.predicate.operator',
      `Unsupported predicate operator ${JSON.stringify(operator)}`,
    );
  }
  const thresholdCanonical = canonicalizeDecimalString(
    raw.predicate.threshold,
    '$.predicate.threshold',
    false,
  );

  if (!isPlainObject(raw.window)) {
    throw new MarketSpecAdapterError(
      'INVALID_MARKETSPEC_SHAPE',
      '$.window',
      'Expected object',
    );
  }
  assertExactKeys(raw.window, ['start', 'end', 'timezone'], '$.window');
  const windowStart = parseMarketSpecTimestamp(
    raw.window.start,
    '$.window.start',
  );
  const windowEnd = parseMarketSpecTimestamp(raw.window.end, '$.window.end');
  if (compareTime(windowStart.instant, windowEnd.instant) >= 0) {
    throw new MarketSpecAdapterError(
      'INVALID_WINDOW',
      '$.window',
      'window.start must be strictly earlier than window.end',
    );
  }
  const timezone = assertIanaTimezone(raw.window.timezone, '$.window.timezone');

  if (!isPlainObject(raw.source)) {
    throw new MarketSpecAdapterError(
      'INVALID_MARKETSPEC_SHAPE',
      '$.source',
      'Expected object',
    );
  }
  assertExactKeys(raw.source, ['id', 'field'], '$.source');
  const sourceId = assertClaimLintIdentifier(
    nonEmptyString(raw.source.id, '$.source.id'),
    '$.source.id',
  );
  const sourceField = assertClaimLintIdentifier(
    nonEmptyString(raw.source.field, '$.source.field'),
    '$.source.field',
  );

  if (
    raw.aggregation === 'min' ||
    raw.aggregation === 'max' ||
    raw.aggregation === 'mean'
  ) {
    throw new MarketSpecAdapterError(
      'UNSUPPORTED_AGGREGATION',
      '$.aggregation',
      `Multi-sample aggregation "${raw.aggregation}" is outside ClaimLint V1 single-observation semantics`,
    );
  }
  if (raw.aggregation !== 'last') {
    throw new MarketSpecAdapterError(
      'INVALID_MARKETSPEC_SHAPE',
      '$.aggregation',
      `Invalid aggregation ${JSON.stringify(raw.aggregation)}`,
    );
  }

  if (raw.sampling !== 'all' && raw.sampling !== 'latest') {
    throw new MarketSpecAdapterError(
      'UNSUPPORTED_SAMPLING',
      '$.sampling',
      `Unsupported sampling mode ${JSON.stringify(raw.sampling)}`,
    );
  }

  if (
    raw.revision_policy !== 'final_only' &&
    raw.revision_policy !== 'latest'
  ) {
    throw new MarketSpecAdapterError(
      'UNSUPPORTED_REVISION_POLICY',
      '$.revision_policy',
      `Unsupported revision_policy ${JSON.stringify(raw.revision_policy)}`,
    );
  }

  if (raw.tie_behavior === 'insufficient') {
    throw new MarketSpecAdapterError(
      'UNSUPPORTED_TIE_BEHAVIOR',
      '$.tie_behavior',
      'tie_behavior="insufficient" routes equality to fallback rather than YES/NO; ClaimLint V1 has no insufficient-on-tie comparator',
    );
  }
  if (raw.tie_behavior !== 'yes' && raw.tie_behavior !== 'no') {
    throw new MarketSpecAdapterError(
      'INVALID_MARKETSPEC_SHAPE',
      '$.tie_behavior',
      `Invalid tie_behavior ${JSON.stringify(raw.tie_behavior)}`,
    );
  }

  if (raw.fallback === 'invalid') {
    throw new MarketSpecAdapterError(
      'UNSUPPORTED_FALLBACK',
      '$.fallback',
      'fallback="invalid" cannot be separated from unknown/insufficient data under ClaimLint V1 UNDEFINED semantics',
    );
  }
  if (raw.fallback !== 'unknown') {
    throw new MarketSpecAdapterError(
      'INVALID_MARKETSPEC_SHAPE',
      '$.fallback',
      `Invalid fallback ${JSON.stringify(raw.fallback)}`,
    );
  }

  if (!isPlainObject(raw.outcomes)) {
    throw new MarketSpecAdapterError(
      'INVALID_MARKETSPEC_SHAPE',
      '$.outcomes',
      'Expected object',
    );
  }
  assertExactKeys(
    raw.outcomes,
    ['yes', 'no', 'unknown', 'invalid'],
    '$.outcomes',
  );
  const outcomes = {
    yes: nonEmptyString(raw.outcomes.yes, '$.outcomes.yes'),
    no: nonEmptyString(raw.outcomes.no, '$.outcomes.no'),
    unknown: nonEmptyString(raw.outcomes.unknown, '$.outcomes.unknown'),
    invalid: nonEmptyString(raw.outcomes.invalid, '$.outcomes.invalid'),
  };
  if (
    outcomes.yes !== 'YES' ||
    outcomes.no !== 'NO' ||
    outcomes.unknown !== 'UNKNOWN' ||
    outcomes.invalid !== 'INVALID'
  ) {
    throw new MarketSpecAdapterError(
      'UNSUPPORTED_OUTCOMES',
      '$.outcomes',
      `Custom outcome strings ${JSON.stringify(outcomes)} are outside ClaimLint V1 fixed YES/NO/UNDEFINED outcomes`,
    );
  }

  const claimId = `${marketId}:${eventId}`;
  assertClaimLintIdentifier(claimId, '$.market_id/event_id');
  const periodId = `${claimId}:window`;
  assertClaimLintIdentifier(periodId, '$.market_id/event_id');

  const contract: MarketSpecContract = {
    schema_version: '0.1',
    market_id: marketId,
    event_id: eventId,
    predicate: {
      operator,
      threshold: raw.predicate.threshold as string,
    },
    window: {
      start: raw.window.start as string,
      end: raw.window.end as string,
      timezone,
    },
    source: {
      id: sourceId,
      field: sourceField,
    },
    aggregation: raw.aggregation,
    sampling: raw.sampling,
    revision_policy: raw.revision_policy,
    tie_behavior: raw.tie_behavior,
    fallback: raw.fallback,
    outcomes,
  };

  return { contract, thresholdCanonical, windowStart, windowEnd };
}

function mapComparator(
  operator: 'above' | 'below',
  tieBehavior: 'yes' | 'no' | 'insufficient',
): ClaimSpecV1['condition']['comparator'] {
  if (tieBehavior === 'insufficient') {
    throw new MarketSpecAdapterError(
      'UNSUPPORTED_TIE_BEHAVIOR',
      '$.tie_behavior',
      'tie_behavior="insufficient" is unsupported',
    );
  }
  if (operator === 'above') return tieBehavior === 'yes' ? '>=' : '>';
  return tieBehavior === 'yes' ? '<=' : '<';
}

function buildInteropManifest(
  contract: MarketSpecContract,
  sourceDigest: string,
  claimSpec: ClaimSpecV1,
  claimSpecDigest: string,
): ProvenanceManifestV1 {
  const docId = 'marketspec-source-contract';
  const bind = (
    claimPath: string,
    jsonPointer: string,
    derivation: ProvenanceBinding['derivation'],
    extra?: { interpretationNote?: string; notes?: string },
  ): ProvenanceBinding => ({
    claimPath,
    documentId: docId,
    locator: { jsonPointer },
    derivation,
    ...(extra?.interpretationNote !== undefined
      ? { interpretationNote: extra.interpretationNote }
      : {}),
    ...(extra?.notes !== undefined ? { notes: extra.notes } : {}),
  });

  const bindings: ProvenanceBinding[] = [
    bind('/schemaVersion', '/schema_version', 'NORMALIZED', {
      notes:
        'Mapped MarketSpec v0.1 contract into ClaimSpecV1 target schema 1.0.',
    }),
    bind('/id', '/market_id', 'DERIVED', {
      notes: 'Composite ClaimSpec identifier "<market_id>:<event_id>".',
    }),
    bind('/title', '/event_id', 'DERIVED'),
    bind('/description', '/schema_version', 'NORMALIZED'),
    bind('/reference/entityId', '/market_id', 'DIRECT'),
    bind('/reference/entityName', '/market_id', 'NORMALIZED'),
    bind('/reference/metricId', '/source/field', 'DIRECT'),
    bind('/reference/metricName', '/source/field', 'NORMALIZED'),
    bind('/reference/metricDefinition', '/aggregation', 'DERIVED'),
    bind('/reference/definitionId', '/event_id', 'DIRECT'),
    bind('/reference/unit', '/source/field', 'POLICY_INTERPRETATION', {
      interpretationNote:
        'MarketSpec v0.1 numeric observations are dimensionless strings; mapped to ClaimSpec unit "count" with policies.units="exact".',
    }),
    bind('/reference/reportingPeriod/id', '/event_id', 'DERIVED'),
    bind('/reference/reportingPeriod/start', '/window/start', 'NORMALIZED'),
    bind('/reference/reportingPeriod/end', '/window/end', 'NORMALIZED'),
    bind('/reference/reportingPeriod/calendar', '/window/timezone', 'DIRECT'),
    bind('/condition/comparator', '/predicate/operator', 'DERIVED', {
      notes: `Combined predicate.operator="${contract.predicate.operator}" with tie_behavior="${contract.tie_behavior}".`,
    }),
    bind('/condition/strike', '/predicate/threshold', 'NORMALIZED'),
    bind('/sources/0/id', '/source/id', 'DIRECT'),
    bind('/sources/0/name', '/source/id', 'NORMALIZED'),
    bind('/sources/0/priority', '/source/id', 'DERIVED'),
    bind('/timing/observationStart', '/window/start', 'NORMALIZED'),
    bind('/timing/observationEnd', '/window/end', 'NORMALIZED'),
    bind(
      '/timing/publicationDeadline',
      '/window/end',
      'POLICY_INTERPRETATION',
      {
        interpretationNote:
          'Aligned period-end publication deadline, determinationAt, and settlementAt to MarketSpec window.end under single-timestamp equivalence assumptions.',
      },
    ),
    bind('/timing/determinationAt', '/window/end', 'POLICY_INTERPRETATION', {
      interpretationNote:
        'Aligned determination cutoff to MarketSpec window.end.',
    }),
    bind('/timing/settlementAt', '/window/end', 'POLICY_INTERPRETATION', {
      interpretationNote:
        'Aligned settlementAt to MarketSpec window.end so immediate evaluation matches terminal window close.',
    }),
    bind('/policies/latePublication', '/window/end', 'DERIVED', {
      notes:
        'Mapped post-window MarketSpec rejection to latePublication="reject".',
    }),
    bind('/policies/sourceConflict', '/revision_policy', 'DERIVED', {
      notes:
        'Mapped conflicting matching revisions to SAME_SOURCE_CONFLICT under sourceConflict="precedence".',
    }),
    bind('/policies/corrections', '/revision_policy', 'DERIVED', {
      notes:
        'Mapped MarketSpec integer revision precedence to freezeAtDetermination.',
    }),
    bind('/policies/provisional', '/revision_policy', 'NORMALIZED'),
    bind('/policies/units', '/source/field', 'POLICY_INTERPRETATION', {
      interpretationNote:
        'Dimensionless MarketSpec observations disable USD conversion via units="exact".',
    }),
    bind('/payout/currency', '/outcomes/yes', 'POLICY_INTERPRETATION', {
      interpretationNote:
        'ClaimSpecV1 binary payout requires currency="USD" and unit payoffs "1"/"0" corresponding to outcomes YES/NO.',
    }),
    bind('/payout/yes', '/outcomes/yes', 'NORMALIZED'),
    bind('/payout/no', '/outcomes/no', 'NORMALIZED'),
  ];

  const manifest: ProvenanceManifestV1 = {
    provenanceVersion: PROVENANCE_VERSION,
    claimId: claimSpec.id,
    claimSpecDigest,
    documents: [
      {
        id: docId,
        title: `MarketSpec v0.1 Contract (${contract.market_id}/${contract.event_id})`,
        publisher: 'MarketSpec upstream schema v0.1',
        documentType: 'external-spec',
        verificationMode: 'referenced',
        sourceUri: `${MARKETSPEC_UPSTREAM_REPO}/blob/${MARKETSPEC_UPSTREAM_REVISION}/src/marketspec/schema/marketspec.schema.json`,
        notes: `Source MarketSpec contract SHA-256: ${sourceDigest}`,
      },
    ],
    bindings,
    adapter: {
      sourceFormat: 'marketspec-v0.1',
      adapterVersion: MARKETSPEC_ADAPTER_VERSION,
      upstreamRepository: MARKETSPEC_UPSTREAM_REPO,
      upstreamRevision: MARKETSPEC_UPSTREAM_REVISION,
      sourceDigest,
      notes:
        'Bounded single-timestamp MarketSpec v0.1 projection; multi-timestamp streams and unsupported options fail closed.',
    },
  };

  const validation = validateProvenanceManifest(claimSpec, manifest);
  if (!validation.strictValid) {
    throw new Error(
      `Internal interop manifest error: ${validation.issues.map((i) => i.message).join('; ')}`,
    );
  }
  return manifest;
}

export function adaptMarketSpecContract(
  raw: unknown,
): AdaptedMarketSpecContract {
  const { contract, thresholdCanonical, windowStart, windowEnd } =
    parseMarketSpecContractForInterop(raw);
  const comparator = mapComparator(
    contract.predicate.operator,
    contract.tie_behavior,
  );
  const claimId = `${contract.market_id}:${contract.event_id}`;
  const periodId = `${claimId}:window`;

  const claimSpec: ClaimSpecV1 = {
    schemaVersion: '1.0',
    id: claimId,
    title: `MarketSpec ${claimId} (${comparator} ${thresholdCanonical})`,
    description: `Fail-closed ClaimLint V1 projection of MarketSpec v0.1 contract ${contract.market_id}/${contract.event_id} (${contract.window.timezone}; fallback=${contract.fallback}).`,
    reference: {
      entityId: contract.market_id,
      entityName: contract.market_id,
      metricId: contract.source.field,
      metricName: contract.source.field,
      metricDefinition: `MarketSpec source '${contract.source.id}' field '${contract.source.field}' aggregated via '${contract.aggregation}' (sampling=${contract.sampling}).`,
      definitionId: contract.event_id,
      unit: 'count',
      reportingPeriod: {
        id: periodId,
        start: windowStart.utcMicros,
        end: windowEnd.utcMicros,
        calendar: contract.window.timezone,
      },
    },
    condition: {
      comparator,
      strike: thresholdCanonical,
    },
    sources: [
      {
        id: contract.source.id,
        name: `MarketSpec source ${contract.source.id}`,
        priority: 1,
      },
    ],
    timing: {
      observationStart: windowStart.utcMicros,
      observationEnd: windowEnd.utcMicros,
      publicationDeadline: windowEnd.utcMicros,
      determinationAt: windowEnd.utcMicros,
      settlementAt: windowEnd.utcMicros,
    },
    policies: {
      latePublication: 'reject',
      sourceConflict: 'precedence',
      corrections: 'freezeAtDetermination',
      provisional:
        contract.revision_policy === 'final_only' ? 'finalOnly' : 'accept',
      units: 'exact',
    },
    payout: {
      currency: 'USD',
      yes: '1',
      no: '0',
    },
  };

  const validation = validateClaim(claimSpec);
  if (!validation.valid) {
    throw new MarketSpecAdapterError(
      'INVALID_MARKETSPEC_SHAPE',
      '$',
      `Translated ClaimSpecV1 failed validation: ${validation.issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`,
    );
  }

  const sourceDigest = computeMarketSpecContractDigest(contract);
  const claimSpecDigest = digestClaimSpec(claimSpec);
  const provenanceManifest = buildInteropManifest(
    contract,
    sourceDigest,
    claimSpec,
    claimSpecDigest,
  );

  return {
    contract,
    sourceDigest,
    claimSpec,
    claimSpecDigest,
    provenanceManifest,
  };
}

export function adaptMarketSpecEvidence(
  contractInput: MarketSpecContract | AdaptedMarketSpecContract,
  rawEvidence: unknown,
  claimSpec: ClaimSpecV1,
): AdaptedMarketSpecEvidence {
  const contract =
    'contract' in contractInput ? contractInput.contract : contractInput;
  const rawList =
    isPlainObject(rawEvidence) &&
    Object.keys(rawEvidence).length === 1 &&
    Object.hasOwn(rawEvidence, 'evidence')
      ? rawEvidence.evidence
      : rawEvidence;

  if (!Array.isArray(rawList)) {
    throw new MarketSpecAdapterError(
      'INVALID_EVIDENCE',
      '$.evidence',
      'Expected array of MarketSpec evidence records (or { evidence: [...] })',
    );
  }

  const parsedRecords: Array<{
    record: MarketSpecEvidenceRecord;
    observed: { instant: string; utcMicros: string };
    canonicalValue: string;
    matchingInWindow: boolean;
    admitted: boolean;
  }> = [];

  const winStart = parseMarketSpecTimestamp(
    contract.window.start,
    '$.window.start',
  );
  const winEnd = parseMarketSpecTimestamp(contract.window.end, '$.window.end');

  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    const itemPath = `$.evidence[${i}]`;
    if (!isPlainObject(item)) {
      throw new MarketSpecAdapterError(
        'INVALID_EVIDENCE',
        itemPath,
        'Expected object',
      );
    }
    assertExactKeys(
      item,
      ['source_id', 'field', 'observed_at', 'value', 'final', 'revision'],
      itemPath,
    );
    const sourceId = assertClaimLintIdentifier(
      nonEmptyString(
        item.source_id,
        `${itemPath}.source_id`,
        'INVALID_EVIDENCE',
      ),
      `${itemPath}.source_id`,
    );
    const field = assertClaimLintIdentifier(
      nonEmptyString(item.field, `${itemPath}.field`, 'INVALID_EVIDENCE'),
      `${itemPath}.field`,
    );
    const observed = parseMarketSpecTimestamp(
      item.observed_at,
      `${itemPath}.observed_at`,
    );
    const canonicalValue = canonicalizeDecimalString(
      item.value,
      `${itemPath}.value`,
      true,
    );
    if (typeof item.final !== 'boolean') {
      throw new MarketSpecAdapterError(
        'INVALID_EVIDENCE',
        `${itemPath}.final`,
        'Expected boolean',
      );
    }
    const revision = item.revision;
    if (
      typeof revision !== 'number' ||
      !Number.isSafeInteger(revision) ||
      revision < 0
    ) {
      throw new MarketSpecAdapterError(
        'INVALID_EVIDENCE',
        `${itemPath}.revision`,
        'Expected non-negative safe integer',
      );
    }

    const record: MarketSpecEvidenceRecord = {
      source_id: sourceId,
      field,
      observed_at: observed.utcMicros,
      value: canonicalValue,
      final: item.final,
      revision,
    };

    const matchesFeed =
      sourceId === contract.source.id && field === contract.source.field;
    const inWindow =
      compareTime(observed.instant, winStart.instant) >= 0 &&
      compareTime(observed.instant, winEnd.instant) <= 0;
    const matchingInWindow = matchesFeed && inWindow;
    const admitted =
      matchingInWindow &&
      (contract.revision_policy !== 'final_only' || item.final);

    parsedRecords.push({
      record,
      observed,
      canonicalValue,
      matchingInWindow,
      admitted,
    });
  }

  const admittedInstants = new Set(
    parsedRecords
      .filter((entry) => entry.admitted)
      .map((entry) => entry.observed.utcMicros),
  );
  if (admittedInstants.size > 1) {
    throw new MarketSpecAdapterError(
      'UNSUPPORTED_MULTI_TIMESTAMP_SERIES',
      '$.evidence',
      `MarketSpec evidence contains ${admittedInstants.size} distinct in-window admitted timestamps; ClaimLint V1 models single period-level observation settlement, not multi-timestamp series selection`,
    );
  }

  const admittedObservedAtUtc =
    admittedInstants.size === 1 ? [...admittedInstants][0] : undefined;

  const distinctAdmittedRevisions = [
    ...new Set(
      parsedRecords
        .filter((entry) => entry.admitted)
        .map((entry) => entry.record.revision),
    ),
  ].sort((a, b) => a - b);

  const uniqueRevisionsToId = new Map<number, string>();
  const seenByRevisionValue = new Map<string, boolean>();

  for (const entry of parsedRecords) {
    if (!entry.admitted) continue;
    const revValueKey = `${entry.record.revision}\u0000${entry.canonicalValue}`;
    const priorFinal = seenByRevisionValue.get(revValueKey);
    if (priorFinal !== undefined && priorFinal !== entry.record.final) {
      throw new MarketSpecAdapterError(
        'INVALID_EVIDENCE',
        '$.evidence',
        `Conflicting finality flags (final=${String(priorFinal)} vs ${String(entry.record.final)}) at revision ${entry.record.revision} and value "${entry.canonicalValue}" cannot be represented as SAME_SOURCE_CONFLICT in ClaimLint V1`,
      );
    }
    seenByRevisionValue.set(revValueKey, entry.record.final);
  }

  const deterministicObsId = (
    entry: (typeof parsedRecords)[number],
    revisesId?: string,
  ): string => {
    const hash = sha256Hex(
      canonicalJson({
        source_id: entry.record.source_id,
        field: entry.record.field,
        observed_at: entry.observed.utcMicros,
        revision: entry.record.revision,
        value: entry.canonicalValue,
        final: entry.record.final,
        revises: revisesId ?? null,
      }),
    );
    return `ms-obs-${hash.slice(0, 16)}`;
  };

  for (const rev of distinctAdmittedRevisions) {
    const prevIdx = distinctAdmittedRevisions.indexOf(rev) - 1;
    const prevId =
      prevIdx >= 0
        ? uniqueRevisionsToId.get(distinctAdmittedRevisions[prevIdx]!)
        : undefined;
    const firstEntry = parsedRecords.find(
      (entry) => entry.admitted && entry.record.revision === rev,
    );
    if (firstEntry) {
      uniqueRevisionsToId.set(rev, deterministicObsId(firstEntry, prevId));
    }
  }

  const observations: EvidenceObservation[] = parsedRecords.map((entry) => {
    let revisesId: string | undefined;
    if (entry.admitted) {
      const idx = distinctAdmittedRevisions.indexOf(entry.record.revision);
      if (idx > 0) {
        revisesId = uniqueRevisionsToId.get(
          distinctAdmittedRevisions[idx - 1]!,
        );
      }
    }

    const inWindow =
      compareTime(entry.observed.instant, winStart.instant) >= 0 &&
      compareTime(entry.observed.instant, winEnd.instant) <= 0;

    // Anchor in-window observations at window.end because ClaimLint rejects
    // publications dated prior to observationEnd.
    const timestamp = inWindow ? winEnd.utcMicros : entry.observed.utcMicros;
    const id = deterministicObsId(entry, revisesId);

    return {
      id,
      sourceId: entry.record.source_id,
      entityId: claimSpec.reference.entityId,
      metricId: entry.record.field,
      definitionId: claimSpec.reference.definitionId,
      value: entry.canonicalValue,
      unit: 'count',
      reportingPeriod: claimSpec.reference.reportingPeriod,
      publishedAt: timestamp,
      availableAt: timestamp,
      status: entry.record.final ? 'final' : 'provisional',
      revisionId: `rev-${entry.record.revision}`,
      ...(revisesId !== undefined ? { revises: revisesId } : {}),
      provenance: {
        marketSpecObservedAt: entry.observed.utcMicros,
        marketSpecRevision: String(entry.record.revision),
      },
    };
  });

  const evidenceDigest = computeMarketSpecEvidenceDigest(
    parsedRecords.map((entry) => entry.record),
  );

  return {
    evidenceDigest,
    evidenceSet: {
      observations,
      events: [],
    },
    ...(admittedObservedAtUtc !== undefined ? { admittedObservedAtUtc } : {}),
  };
}

export function verifyMarketSpecEquivalence(
  adaptedContract: AdaptedMarketSpecContract,
  adaptedEvidence: AdaptedMarketSpecEvidence,
  marketSpecStatus: MarketSpecOutcomeStatus,
  marketSpecReason?: string,
): {
  resolution: ResolutionResult;
  comparison: EquivalenceReport;
} {
  const resolution = resolve(
    adaptedContract.claimSpec,
    adaptedEvidence.evidenceSet,
    { asOf: adaptedContract.claimSpec.timing.settlementAt },
  );

  const failures: string[] = [];
  let expectedOutcome: 'YES' | 'NO' | 'UNDEFINED';

  if (marketSpecStatus === 'yes') {
    expectedOutcome = 'YES';
    if (resolution.status !== 'YES') {
      failures.push(
        `Expected ClaimLint YES for MarketSpec "yes", got ${resolution.status} (${resolution.reasonCodes.join(', ')})`,
      );
    }
  } else if (marketSpecStatus === 'no') {
    expectedOutcome = 'NO';
    if (resolution.status !== 'NO') {
      failures.push(
        `Expected ClaimLint NO for MarketSpec "no", got ${resolution.status} (${resolution.reasonCodes.join(', ')})`,
      );
    }
  } else {
    expectedOutcome = 'UNDEFINED';
    if (resolution.status !== 'UNDEFINED') {
      failures.push(
        `Expected ClaimLint UNDEFINED for MarketSpec "${marketSpecStatus}", got ${resolution.status} (${resolution.reasonCodes.join(', ')})`,
      );
    } else if (
      marketSpecStatus === 'unknown' &&
      !resolution.reasonCodes.includes('MISSING_DATA_POLICY_MISSING')
    ) {
      failures.push(
        `Expected MISSING_DATA_POLICY_MISSING for MarketSpec "unknown", got ${resolution.reasonCodes.join(', ')}`,
      );
    } else if (
      marketSpecStatus === 'invalid' &&
      marketSpecReason === 'conflicting_evidence' &&
      !resolution.reasonCodes.includes('SAME_SOURCE_CONFLICT')
    ) {
      failures.push(
        `Expected SAME_SOURCE_CONFLICT for MarketSpec "conflicting_evidence", got ${resolution.reasonCodes.join(', ')}`,
      );
    }
  }

  return {
    resolution,
    comparison: {
      equivalent: failures.length === 0,
      expectedOutcome,
      claimLintStatus: resolution.status,
      claimLintReasonCodes: resolution.reasonCodes,
      failures,
    },
  };
}

export function runAdversarialInteropCheck(
  adaptedContract: AdaptedMarketSpecContract,
  runs = 50,
  seed = 18472941,
): CheckReport {
  return checkClaim(adaptedContract.claimSpec, { runs, seed });
}

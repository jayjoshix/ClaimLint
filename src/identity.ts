import { canonicalJson, digest, lexical } from './canonical.js';
import type { CheckReport } from './check.js';
import {
  EvaluationContextSchema,
  EvidenceSetSchema,
  type ClaimSpecV1,
  type EvaluationContext,
  type EvidenceSet,
  type ResolutionResult,
  type ResolutionStatus,
  type TraceStep,
} from './model.js';
import { validateClaim } from './validation.js';

export interface SemanticResolution {
  status: ResolutionStatus;
  terminal: boolean;
  payout?: { currency: 'USD'; amount: string };
  reviewProcessId?: string;
  reasonCodes: string[];
  evidenceUsed: string[];
}

function normalizeUniqueSorted<T extends { id: string }>(
  items: readonly T[],
): T[] {
  const byEncoded = new Map<string, T>();
  for (const item of items) {
    const encoded = canonicalJson(item);
    if (!byEncoded.has(encoded)) byEncoded.set(encoded, item);
  }
  return [...byEncoded.entries()]
    .sort(
      ([encodedA, itemA], [encodedB, itemB]) =>
        lexical(itemA.id, itemB.id) || lexical(encodedA, encodedB),
    )
    .map(([, item]) => item);
}

/** Normalize an already-validated ClaimSpecV1 into canonical identity form. */
export function normalizeClaimSpec(spec: ClaimSpecV1): ClaimSpecV1 {
  return {
    ...spec,
    sources: [...spec.sources].sort(
      (a, b) => a.priority - b.priority || lexical(a.id, b.id),
    ),
  };
}

/** Validate and canonicalize a ClaimSpecV1 input for deterministic hashing. */
export function canonicalClaimSpec(input: unknown): ClaimSpecV1 {
  const validation = validateClaim(input);
  if (!validation.valid) {
    throw new RangeError(
      `Invalid ClaimSpecV1: ${validation.issues
        .map((issue) => `${issue.path || '<root>'}: ${issue.message}`)
        .join('; ')}`,
    );
  }
  return normalizeClaimSpec(validation.spec);
}

export function digestClaimSpec(input: unknown): string {
  return digest(canonicalClaimSpec(input));
}

/** Validate and canonicalize an EvidenceSet input (instants normalized, arrays deduplicated and ID-sorted). */
export function canonicalEvidenceSet(input: unknown): EvidenceSet {
  const parsed = EvidenceSetSchema.safeParse(input);
  if (!parsed.success) {
    throw new RangeError(
      `Invalid EvidenceSet: ${parsed.error.issues
        .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
        .join('; ')}`,
    );
  }
  return {
    observations: normalizeUniqueSorted(parsed.data.observations),
    events: normalizeUniqueSorted(parsed.data.events),
  };
}

export function digestEvidenceSet(input: unknown): string {
  return digest(canonicalEvidenceSet(input));
}

/** Validate and canonicalize an EvaluationContext input (instants normalized to UTC ISO-8601). */
export function canonicalEvaluationContext(input: unknown): EvaluationContext {
  const parsed = EvaluationContextSchema.safeParse(input);
  if (!parsed.success) {
    throw new RangeError(
      `Invalid EvaluationContext: ${parsed.error.issues
        .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
        .join('; ')}`,
    );
  }
  return parsed.data;
}

export function digestEvaluationContext(input: unknown): string {
  return digest(canonicalEvaluationContext(input));
}

export interface SemanticResolutionInput {
  status: ResolutionStatus;
  terminal: boolean;
  payout?: { currency: 'USD'; amount: string } | undefined;
  reviewProcessId?: string | undefined;
  reasonCodes: readonly string[];
  evidenceUsed: readonly string[];
}

/**
 * Extract the semantically stable subset of ResolutionResult.
 * Excludes implementation-specific engineVersion and diagnostic trace steps.
 */
export function canonicalResolutionResult(
  result: ResolutionResult | SemanticResolution | SemanticResolutionInput,
): SemanticResolution {
  const normalized: SemanticResolution = {
    status: result.status,
    terminal: result.terminal,
    reasonCodes: [...result.reasonCodes],
    evidenceUsed: [...new Set(result.evidenceUsed)].sort(lexical),
  };
  if (result.payout !== undefined)
    normalized.payout = {
      currency: result.payout.currency,
      amount: result.payout.amount,
    };
  if (result.reviewProcessId !== undefined)
    normalized.reviewProcessId = result.reviewProcessId;
  return normalized;
}

export function digestResolutionResult(
  result: ResolutionResult | SemanticResolution | SemanticResolutionInput,
): string {
  return digest(canonicalResolutionResult(result));
}

/** Normalize trace steps while preserving evaluation step order. */
export function canonicalTrace(trace: readonly TraceStep[]): TraceStep[] {
  return trace.map((step) => ({
    code: step.code,
    data: JSON.parse(canonicalJson(step.data)) as TraceStep['data'],
  }));
}

export function digestTrace(trace: readonly TraceStep[]): string {
  return digest(canonicalTrace(trace));
}

/**
 * Compute deterministic SHA-256 digest of a CheckReport.
 * Bound to engineVersion, fast-check seed/run-count, and shrink behavior.
 */
export function digestCheckReport(report: CheckReport): string {
  return digest(report);
}

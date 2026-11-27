export * from './model.js';
export { validateClaim, type ValidationResult } from './validation.js';
export { resolve } from './resolver.js';
export {
  checkClaim,
  PROPERTY_IDS,
  type CheckReport,
  type CheckOptions,
  type PropertyCheckResult,
  type ScenarioResult,
} from './check.js';
export {
  SCENARIOS,
  primarySources,
  observation,
  worldEvent,
  state,
  decision,
  expectedBoundary,
  admissibleBoundaryValue,
  fineBoundaryValue,
  type AdversarialScenario,
  type ScenarioState,
} from './scenarios.js';
export { canonicalJson, digest, lexical } from './canonical.js';
export {
  canonicalClaimSpec,
  digestClaimSpec,
  canonicalEvidenceSet,
  digestEvidenceSet,
  canonicalEvaluationContext,
  digestEvaluationContext,
  canonicalResolutionResult,
  digestResolutionResult,
  canonicalTrace,
  digestTrace,
  digestCheckReport,
  type SemanticResolution,
} from './identity.js';
export {
  REASON_CODES,
  TRACE_ONLY_CODES,
  TRACE_CODES,
  FINDING_CODES,
  REASON_CODE_REGISTRY,
  TRACE_CODE_REGISTRY,
  FINDING_CODE_REGISTRY,
  type ReasonCode,
  type TraceCode,
  type FindingCode,
  type CodeSurface,
  type ReasonCodeDescriptor,
  type TraceCodeDescriptor,
  type FindingCodeDescriptor,
} from './codes.js';
export {
  PUBLIC_SCHEMAS,
  SCHEMA_BASE_URI,
  buildPublicJsonSchema,
  renderPublicJsonSchema,
  type PublicSchemaSpec,
} from './schemas.js';
export {
  runConformance,
  defaultCorpusDir,
  ConformanceCorpusError,
  ConformanceManifestSchema,
  ConformanceExpectedSchema,
  type ConformanceOptions,
  type ConformanceReport,
  type ConformanceCaseResult,
  type ConformanceExpected,
} from './conformance.js';

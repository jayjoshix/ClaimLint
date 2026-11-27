import { z } from 'zod';
import { DECIMAL_PATTERN } from './decimal.js';
import {
  CheckReportSchema,
  ClaimSpecV1Schema,
  DecimalSchema,
  EvaluationContextSchema,
  EvidenceObservationSchema,
  EvidenceSetSchema,
  FindingSchema,
  InstantSchema,
  PropertyCheckResultSchema,
  ResolutionResultSchema,
  ScenarioResultSchema,
  TraceStepSchema,
  ValidationIssueSchema,
  WorldEventSchema,
} from './model.js';

export interface PublicSchemaSpec {
  readonly id: string;
  readonly filename: string;
  readonly title: string;
  readonly description: string;
  readonly schema: z.ZodType;
}

export const SCHEMA_BASE_URI = 'https://claimlint.dev/schemas/v1/';

export const PUBLIC_SCHEMAS: readonly PublicSchemaSpec[] = [
  {
    id: 'ClaimSpecV1',
    filename: 'claim-spec.schema.json',
    title: 'ClaimSpecV1',
    description:
      'ClaimLint v1.0 binary numeric claim specification. Cross-field domain invariants (source priority uniqueness, replacement acyclicity, timing order, reporting-period equality, payout bounds, dispute binding) are enforced by validateClaim in addition to JSON Schema.',
    schema: ClaimSpecV1Schema,
  },
  {
    id: 'EvidenceSet',
    filename: 'evidence-set.schema.json',
    title: 'EvidenceSet',
    description:
      'ClaimLint v1.0 evidence container holding observations and world events.',
    schema: EvidenceSetSchema,
  },
  {
    id: 'EvidenceObservation',
    filename: 'evidence-observation.schema.json',
    title: 'EvidenceObservation',
    description:
      'Single reported scalar observation in a ClaimLint EvidenceSet.',
    schema: EvidenceObservationSchema,
  },
  {
    id: 'WorldEvent',
    filename: 'world-event.schema.json',
    title: 'WorldEvent',
    description:
      'Supplied external structural or source-availability event in a ClaimLint EvidenceSet.',
    schema: WorldEventSchema,
  },
  {
    id: 'EvaluationContext',
    filename: 'evaluation-context.schema.json',
    title: 'EvaluationContext',
    description:
      'Explicit evaluation time context. settlementAttemptAt <= asOf is enforced by the resolver and CLI.',
    schema: EvaluationContextSchema,
  },
  {
    id: 'ResolutionResult',
    filename: 'resolution-result.schema.json',
    title: 'ResolutionResult',
    description: 'Deterministic ClaimLint v1.0 resolution output.',
    schema: ResolutionResultSchema,
  },
  {
    id: 'TraceStep',
    filename: 'trace-step.schema.json',
    title: 'TraceStep',
    description: 'Structured diagnostic step in a ResolutionResult trace.',
    schema: TraceStepSchema,
  },
  {
    id: 'CheckReport',
    filename: 'check-report.schema.json',
    title: 'CheckReport',
    description:
      'ClaimLint adversarial check report covering static validation, named scenarios, and generated properties.',
    schema: CheckReportSchema,
  },
  {
    id: 'Finding',
    filename: 'finding.schema.json',
    title: 'Finding',
    description: 'Semantic or validation finding in a ClaimLint CheckReport.',
    schema: FindingSchema,
  },
  {
    id: 'PropertyCheckResult',
    filename: 'property-check-result.schema.json',
    title: 'PropertyCheckResult',
    description:
      'Execution summary for one generated property in a ClaimLint CheckReport.',
    schema: PropertyCheckResultSchema,
  },
  {
    id: 'ScenarioResult',
    filename: 'scenario-result.schema.json',
    title: 'ScenarioResult',
    description:
      'Execution summary for one named adversarial scenario in a ClaimLint CheckReport.',
    schema: ScenarioResultSchema,
  },
  {
    id: 'ValidationIssue',
    filename: 'validation-issue.schema.json',
    title: 'ValidationIssue',
    description: 'Static specification validation issue.',
    schema: ValidationIssueSchema,
  },
] as const;

export function buildPublicJsonSchema(
  entry: PublicSchemaSpec,
): Record<string, unknown> {
  const generated = z.toJSONSchema(entry.schema, {
    io: 'input',
    target: 'draft-2020-12',
    override: ({ zodSchema, jsonSchema }) => {
      if (zodSchema === DecimalSchema) {
        Object.assign(jsonSchema, {
          type: 'string',
          minLength: 1,
          maxLength: 128,
          pattern: DECIMAL_PATTERN.source,
          not: { const: '-0' },
          description:
            'Canonical base-10 decimal string (max 128 characters; no exponent, no trailing fractional zeros, no -0).',
        });
      } else if (
        zodSchema === InstantSchema ||
        zodSchema ===
          (InstantSchema as unknown as { def?: { in?: unknown } }).def?.in
      ) {
        Object.assign(jsonSchema, {
          type: 'string',
          minLength: 1,
          maxLength: 64,
          pattern: '(?:Z|[+-]\\d{2}:\\d{2})$',
          description:
            'ISO-8601 instant string with explicit UTC offset; full calendar validity and leap-second (:60) rejection are enforced at runtime.',
        });
      }
    },
  }) as Record<string, unknown>;

  const ordered: Record<string, unknown> = {
    $schema:
      generated.$schema ?? 'https://json-schema.org/draft/2020-12/schema',
    $id: `${SCHEMA_BASE_URI}${entry.filename}`,
    title: entry.title,
    description: entry.description,
  };
  for (const [key, value] of Object.entries(generated)) {
    if (
      key === '$schema' ||
      key === '$id' ||
      key === 'title' ||
      key === 'description'
    )
      continue;
    ordered[key] = value;
  }
  return ordered;
}

export function renderPublicJsonSchema(entry: PublicSchemaSpec): string {
  return `${JSON.stringify(buildPublicJsonSchema(entry), null, 2)}\n`;
}

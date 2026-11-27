import { readFile, stat } from 'node:fs/promises';
import { join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { canonicalJson, lexical } from './canonical.js';
import {
  canonicalResolutionResult,
  digestClaimSpec,
  digestEvaluationContext,
  digestEvidenceSet,
  digestResolutionResult,
} from './identity.js';
import {
  CONFORMANCE_CORPUS_VERSION,
  ClaimSpecV1Schema,
  DecimalSchema,
  ENGINE_VERSION,
  EvaluationContextSchema,
  EvidenceSetSchema,
  ResolutionResultSchema,
  ResolutionStatusSchema,
  type ResolutionStatus,
} from './model.js';
import { resolve } from './resolver.js';
import { validateClaim } from './validation.js';

const MAX_CORPUS_FILE_BYTES = 8 * 1024 * 1024;
const SAFE_CASE_SEGMENT = /^[a-z0-9][a-z0-9-]*$/;
const SHA256_HEX = /^[a-f0-9]{64}$/;

export class ConformanceCorpusError extends Error {}

const ManifestEntrySchema = z.strictObject({
  id: z.string().regex(SAFE_CASE_SEGMENT),
  category: z.string().min(1).max(128),
  path: z.string().regex(SAFE_CASE_SEGMENT),
});

export const ConformanceManifestSchema = z.strictObject({
  corpusVersion: z.literal(CONFORMANCE_CORPUS_VERSION),
  schemaVersion: z.literal('1.0'),
  cases: z.array(ManifestEntrySchema).min(1),
});

export const ConformanceExpectedSchema = z.strictObject({
  corpusVersion: z.literal(CONFORMANCE_CORPUS_VERSION),
  id: z.string().regex(SAFE_CASE_SEGMENT),
  category: z.string().min(1).max(128),
  description: z.string().min(1).max(2000),
  validation: z.strictObject({
    claimSchemaValid: z.boolean(),
    claimValid: z.boolean(),
    evidenceSchemaValid: z.boolean(),
    contextSchemaValid: z.boolean(),
    expectedIssueCodes: z.array(z.string().min(1)).optional(),
  }),
  digests: z.strictObject({
    claimSpec: z.string().regex(SHA256_HEX).nullable(),
    evidenceSet: z.string().regex(SHA256_HEX).nullable(),
    evaluationContext: z.string().regex(SHA256_HEX).nullable(),
    semanticResolution: z.string().regex(SHA256_HEX),
  }),
  resolution: z.strictObject({
    status: ResolutionStatusSchema,
    terminal: z.boolean(),
    payout: z
      .strictObject({
        currency: z.literal('USD'),
        amount: DecimalSchema,
      })
      .optional(),
    reviewProcessId: z.string().min(1).optional(),
    reasonCodes: z.array(z.string().min(1)).min(1),
    evidenceUsed: z.array(z.string().min(1)),
  }),
});

export type ConformanceExpected = z.infer<typeof ConformanceExpectedSchema>;

export interface ConformanceCaseResult {
  id: string;
  category: string;
  description: string;
  status: 'PASS' | 'FAIL';
  expectedStatus: ResolutionStatus;
  actualStatus?: ResolutionStatus;
  failures: string[];
}

export interface ConformanceReport {
  corpusVersion: string;
  engineVersion: string;
  total: number;
  passed: number;
  failed: number;
  results: ConformanceCaseResult[];
}

export interface ConformanceOptions {
  corpusDir?: string;
  caseId?: string;
}

export function defaultCorpusDir(): string {
  return fileURLToPath(new URL('../conformance/v1', import.meta.url));
}

async function readBoundedJson(path: string): Promise<unknown> {
  const info = await stat(path);
  if (!info.isFile())
    throw new ConformanceCorpusError(`Expected regular file: ${path}`);
  if (info.size > MAX_CORPUS_FILE_BYTES)
    throw new ConformanceCorpusError(`File exceeds 8 MiB limit: ${path}`);
  const raw = await readFile(path, 'utf8');
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new ConformanceCorpusError(`Invalid JSON: ${path}`);
  }
}

export async function runConformance(
  options: ConformanceOptions = {},
): Promise<ConformanceReport> {
  const corpusDir = resolvePath(options.corpusDir ?? defaultCorpusDir());
  if (options.caseId !== undefined && !SAFE_CASE_SEGMENT.test(options.caseId)) {
    throw new ConformanceCorpusError(
      `Invalid case identifier: ${options.caseId}`,
    );
  }
  const manifestRaw = await readBoundedJson(join(corpusDir, 'manifest.json'));
  const manifestParsed = ConformanceManifestSchema.safeParse(manifestRaw);
  if (!manifestParsed.success) {
    throw new ConformanceCorpusError(
      `Malformed conformance manifest: ${manifestParsed.error.issues
        .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
        .join('; ')}`,
    );
  }
  const manifest = manifestParsed.data;
  const seenIds = new Set<string>();
  const seenPaths = new Set<string>();
  for (const entry of manifest.cases) {
    if (seenIds.has(entry.id))
      throw new ConformanceCorpusError(`Duplicate case ID: ${entry.id}`);
    if (seenPaths.has(entry.path))
      throw new ConformanceCorpusError(`Duplicate case path: ${entry.path}`);
    if (entry.id !== entry.path) {
      throw new ConformanceCorpusError(
        `Case path must match case id (${entry.id} !== ${entry.path})`,
      );
    }
    seenIds.add(entry.id);
    seenPaths.add(entry.path);
  }
  const selected = [...manifest.cases]
    .filter((entry) => !options.caseId || entry.id === options.caseId)
    .sort((a, b) => lexical(a.id, b.id));
  if (options.caseId !== undefined && selected.length === 0) {
    throw new ConformanceCorpusError(
      `Unknown conformance case: ${options.caseId}`,
    );
  }

  const results: ConformanceCaseResult[] = [];
  for (const entry of selected) {
    const caseDir = join(corpusDir, entry.path);
    const [claimInput, evidenceInput, contextInput, expectedRaw] =
      await Promise.all([
        readBoundedJson(join(caseDir, 'claim.json')),
        readBoundedJson(join(caseDir, 'evidence.json')),
        readBoundedJson(join(caseDir, 'context.json')),
        readBoundedJson(join(caseDir, 'expected.json')),
      ]);
    const expectedParsed = ConformanceExpectedSchema.safeParse(expectedRaw);
    if (!expectedParsed.success) {
      throw new ConformanceCorpusError(
        `Malformed expected.json for ${entry.id}: ${expectedParsed.error.issues
          .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
          .join('; ')}`,
      );
    }
    const expected = expectedParsed.data;
    if (expected.id !== entry.id || expected.category !== entry.category) {
      throw new ConformanceCorpusError(
        `Case metadata mismatch between manifest and expected.json for ${entry.id}`,
      );
    }

    const failures: string[] = [];
    const claimSchema = ClaimSpecV1Schema.safeParse(claimInput);
    const claimValidation = validateClaim(claimInput);
    const evidenceSchema = EvidenceSetSchema.safeParse(evidenceInput);
    const contextSchema = EvaluationContextSchema.safeParse(contextInput);

    if (claimSchema.success !== expected.validation.claimSchemaValid) {
      failures.push(
        `claimSchemaValid: expected ${expected.validation.claimSchemaValid}, got ${claimSchema.success}`,
      );
    }
    if (claimValidation.valid !== expected.validation.claimValid) {
      failures.push(
        `claimValid: expected ${expected.validation.claimValid}, got ${claimValidation.valid}`,
      );
    }
    if (expected.validation.expectedIssueCodes) {
      const actualCodes = claimValidation.valid
        ? []
        : [...new Set(claimValidation.issues.map((i) => i.code))].sort(lexical);
      const expectedCodes = [
        ...new Set(expected.validation.expectedIssueCodes),
      ].sort(lexical);
      if (canonicalJson(actualCodes) !== canonicalJson(expectedCodes)) {
        failures.push(
          `expectedIssueCodes: expected ${JSON.stringify(expectedCodes)}, got ${JSON.stringify(actualCodes)}`,
        );
      }
    }
    if (evidenceSchema.success !== expected.validation.evidenceSchemaValid) {
      failures.push(
        `evidenceSchemaValid: expected ${expected.validation.evidenceSchemaValid}, got ${evidenceSchema.success}`,
      );
    }
    if (contextSchema.success !== expected.validation.contextSchemaValid) {
      failures.push(
        `contextSchemaValid: expected ${expected.validation.contextSchemaValid}, got ${contextSchema.success}`,
      );
    }

    const actualClaimDigest = claimValidation.valid
      ? digestClaimSpec(claimInput)
      : null;
    if (actualClaimDigest !== expected.digests.claimSpec) {
      failures.push(
        `digests.claimSpec: expected ${expected.digests.claimSpec}, got ${actualClaimDigest}`,
      );
    }
    const actualEvidenceDigest = evidenceSchema.success
      ? digestEvidenceSet(evidenceInput)
      : null;
    if (actualEvidenceDigest !== expected.digests.evidenceSet) {
      failures.push(
        `digests.evidenceSet: expected ${expected.digests.evidenceSet}, got ${actualEvidenceDigest}`,
      );
    }
    const actualContextDigest = contextSchema.success
      ? digestEvaluationContext(contextInput)
      : null;
    if (actualContextDigest !== expected.digests.evaluationContext) {
      failures.push(
        `digests.evaluationContext: expected ${expected.digests.evaluationContext}, got ${actualContextDigest}`,
      );
    }

    const actual = resolve(claimInput, evidenceInput, contextInput);
    const resultShape = ResolutionResultSchema.safeParse(actual);
    if (!resultShape.success) {
      failures.push(
        `ResolutionResult schema mismatch: ${resultShape.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}`,
      );
    }
    const actualSemantic = canonicalResolutionResult(actual);
    const expectedSemantic = canonicalResolutionResult(expected.resolution);
    if (canonicalJson(actualSemantic) !== canonicalJson(expectedSemantic)) {
      failures.push(
        `semanticResolution mismatch: expected ${canonicalJson(expectedSemantic)}, got ${canonicalJson(actualSemantic)}`,
      );
    }
    const actualSemanticDigest = digestResolutionResult(actual);
    if (actualSemanticDigest !== expected.digests.semanticResolution) {
      failures.push(
        `digests.semanticResolution: expected ${expected.digests.semanticResolution}, got ${actualSemanticDigest}`,
      );
    }

    results.push({
      id: entry.id,
      category: entry.category,
      description: expected.description,
      status: failures.length === 0 ? 'PASS' : 'FAIL',
      expectedStatus: expected.resolution.status,
      actualStatus: actual.status,
      failures,
    });
  }

  const passed = results.filter((r) => r.status === 'PASS').length;
  return {
    corpusVersion: manifest.corpusVersion,
    engineVersion: ENGINE_VERSION,
    total: results.length,
    passed,
    failed: results.length - passed,
    results,
  };
}

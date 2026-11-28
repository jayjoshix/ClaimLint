import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { canonicalJson, digest, lexical } from './canonical.js';
import { digestClaimSpec } from './identity.js';
import { InstantSchema, type ClaimSpecV1 } from './model.js';
import { validateClaim } from './validation.js';

export const PROVENANCE_VERSION = '1.0' as const;
const MAX_LOCAL_SOURCE_BYTES = 16 * 1024 * 1024;
const idSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._:-]*$/,
    'Identifier must start with [A-Za-z0-9] and contain only [A-Za-z0-9._:-]',
  );
const shortText = z.string().min(1).max(500);
const text = z.string().min(1).max(4000);
const sha256Hex = z
  .string()
  .regex(
    /^[a-f0-9]{64}$/,
    'Expected 64-character lowercase SHA-256 hex digest',
  );
const safeUriSchema = z
  .string()
  .min(1)
  .max(2000)
  .refine(
    (value) => !/\s/.test(value) && /^(?:https?:\/\/|urn:)/i.test(value),
    'sourceUri must be an http(s):// URL or urn: URI without whitespace',
  );

export const PROVENANCE_DOCUMENT_TYPES = [
  'rulebook',
  'filing',
  'methodology',
  'contract',
  'amendment',
  'external-spec',
  'synthetic-source',
  'other',
] as const;
export const ProvenanceDocumentTypeSchema = z.enum(PROVENANCE_DOCUMENT_TYPES);
export type ProvenanceDocumentType = z.infer<
  typeof ProvenanceDocumentTypeSchema
>;

export const PROVENANCE_VERIFICATION_MODES = [
  'referenced',
  'content-verified',
] as const;
export const ProvenanceVerificationModeSchema = z.enum(
  PROVENANCE_VERIFICATION_MODES,
);
export type ProvenanceVerificationMode = z.infer<
  typeof ProvenanceVerificationModeSchema
>;

export const PROVENANCE_DERIVATIONS = [
  'DIRECT',
  'NORMALIZED',
  'DERIVED',
  'POLICY_INTERPRETATION',
] as const;
export const ProvenanceDerivationSchema = z.enum(PROVENANCE_DERIVATIONS);
export type ProvenanceDerivation = z.infer<typeof ProvenanceDerivationSchema>;

export const UNSUPPORTED_RULE_REASONS = [
  'OUT_OF_SCOPE_V1',
  'GOVERNANCE_DISCRETION',
  'QUALITATIVE_CONDITION',
  'MULTI_OUTCOME',
  'SERIES_AGGREGATION',
  'CUSTOM_FORMULA',
  'MANUAL_OVERRIDE',
] as const;
export const UnsupportedRuleReasonSchema = z.enum(UNSUPPORTED_RULE_REASONS);
export type UnsupportedRuleReason = z.infer<typeof UnsupportedRuleReasonSchema>;

const FORBIDDEN_POINTER_SEGMENTS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export function parseJsonPointer(pointer: string): string[] {
  if (pointer === '') return [];
  if (!pointer.startsWith('/')) {
    throw new Error(
      `Invalid RFC 6901 JSON Pointer "${pointer}": must be empty or start with '/'`,
    );
  }
  const rawSegments = pointer.slice(1).split('/');
  return rawSegments.map((segment) => {
    for (let i = 0; i < segment.length; i++) {
      if (segment[i] === '~') {
        const next = segment[i + 1];
        if (next !== '0' && next !== '1') {
          throw new Error(`Invalid RFC 6901 escape in pointer "${pointer}"`);
        }
        i += 1;
      }
    }
    const decoded = segment.replaceAll('~1', '/').replaceAll('~0', '~');
    if (FORBIDDEN_POINTER_SEGMENTS.has(decoded)) {
      throw new Error(
        `Forbidden JSON Pointer segment "${decoded}" in "${pointer}"`,
      );
    }
    return decoded;
  });
}

export function isValidJsonPointer(pointer: string): boolean {
  try {
    parseJsonPointer(pointer);
    return true;
  } catch {
    return false;
  }
}

export function resolveJsonPointer(
  root: unknown,
  pointer: string,
): { found: true; value: unknown } | { found: false; reason: string } {
  let segments: string[];
  try {
    segments = parseJsonPointer(pointer);
  } catch (error) {
    return {
      found: false,
      reason: error instanceof Error ? error.message : 'Invalid JSON Pointer',
    };
  }
  let current: unknown = root;
  for (const segment of segments) {
    if (current === null || typeof current !== 'object') {
      return {
        found: false,
        reason: `Cannot traverse scalar at segment "${segment}" in "${pointer}"`,
      };
    }
    if (Array.isArray(current)) {
      if (!/^(?:0|[1-9][0-9]*)$/.test(segment)) {
        return {
          found: false,
          reason: `Invalid array index "${segment}" in pointer "${pointer}"`,
        };
      }
      const index = Number(segment);
      if (
        !Number.isSafeInteger(index) ||
        index < 0 ||
        index >= current.length
      ) {
        return {
          found: false,
          reason: `Array index ${segment} out of bounds in pointer "${pointer}"`,
        };
      }
      current = current[index];
      continue;
    }
    const record = current as Record<string, unknown>;
    if (!Object.hasOwn(record, segment) || record[segment] === undefined) {
      return {
        found: false,
        reason: `Missing property "${segment}" in pointer "${pointer}"`,
      };
    }
    current = record[segment];
  }
  return { found: true, value: current };
}

export const ProvenanceLocatorSchema = z
  .strictObject({
    section: z.string().min(1).max(256).optional(),
    heading: z.string().min(1).max(500).optional(),
    table: z.string().min(1).max(256).optional(),
    page: z.number().int().min(1).optional(),
    paragraph: z
      .union([z.number().int().min(1), z.string().min(1).max(128)])
      .optional(),
    lineStart: z.number().int().min(1).optional(),
    lineEnd: z.number().int().min(1).optional(),
    uriFragment: z.string().min(1).max(500).optional(),
    jsonPointer: z
      .string()
      .min(1)
      .max(500)
      .refine(
        (value) => isValidJsonPointer(value),
        'locator.jsonPointer must be a valid RFC 6901 JSON Pointer',
      )
      .optional(),
  })
  .superRefine((locator, ctx) => {
    const hasCoordinate =
      locator.section !== undefined ||
      locator.heading !== undefined ||
      locator.table !== undefined ||
      locator.page !== undefined ||
      locator.paragraph !== undefined ||
      locator.lineStart !== undefined ||
      locator.lineEnd !== undefined ||
      locator.uriFragment !== undefined ||
      locator.jsonPointer !== undefined;
    if (!hasCoordinate) {
      ctx.addIssue({
        code: 'custom',
        message:
          'Locator must supply at least one structural coordinate (section, heading, table, page, paragraph, lineStart/lineEnd, uriFragment, or jsonPointer)',
      });
    }
    if (locator.lineEnd !== undefined && locator.lineStart === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['lineEnd'],
        message: 'lineEnd requires lineStart',
      });
    }
    if (
      locator.lineStart !== undefined &&
      locator.lineEnd !== undefined &&
      locator.lineEnd < locator.lineStart
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['lineEnd'],
        message: 'lineEnd must be greater than or equal to lineStart',
      });
    }
  });
export type ProvenanceLocator = z.infer<typeof ProvenanceLocatorSchema>;

export const ProvenanceDocumentSchema = z
  .strictObject({
    id: idSchema,
    title: text,
    publisher: text,
    documentType: ProvenanceDocumentTypeSchema,
    verificationMode: ProvenanceVerificationModeSchema,
    sourceUri: safeUriSchema.optional(),
    localPath: z.string().min(1).max(500).optional(),
    contentDigest: sha256Hex.optional(),
    retrievedAt: InstantSchema.optional(),
    effectiveAt: InstantSchema.optional(),
    version: z.string().min(1).max(128).optional(),
    notes: text.optional(),
  })
  .superRefine((doc, ctx) => {
    if (doc.verificationMode === 'referenced') {
      if (doc.sourceUri === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['sourceUri'],
          message: 'referenced documents must provide sourceUri',
        });
      }
      if (doc.localPath !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['localPath'],
          message:
            'referenced documents must not specify localPath (use content-verified for local byte-verified files)',
        });
      }
      if (doc.contentDigest !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['contentDigest'],
          message:
            'referenced documents must not declare contentDigest without verifiable local bytes',
        });
      }
      return;
    }
    if (doc.localPath === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['localPath'],
        message:
          'content-verified documents must provide a safe root-relative localPath',
      });
    }
    if (doc.contentDigest === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['contentDigest'],
        message:
          'content-verified documents must provide a 64-char hex contentDigest',
      });
    }
  });
export type ProvenanceDocument = z.infer<typeof ProvenanceDocumentSchema>;

export const ProvenanceBindingSchema = z
  .strictObject({
    claimPath: z
      .string()
      .min(2)
      .max(500)
      .refine(
        (value) => value.startsWith('/') && isValidJsonPointer(value),
        'claimPath must be a non-empty field-level RFC 6901 JSON Pointer starting with "/"',
      ),
    documentId: idSchema,
    locator: ProvenanceLocatorSchema,
    derivation: ProvenanceDerivationSchema,
    excerpt: shortText.optional(),
    interpretationNote: z.string().min(1).max(2000).optional(),
    ruleId: idSchema.optional(),
    notes: text.optional(),
  })
  .superRefine((binding, ctx) => {
    if (
      binding.derivation === 'POLICY_INTERPRETATION' &&
      binding.interpretationNote === undefined
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['interpretationNote'],
        message:
          'POLICY_INTERPRETATION bindings require interpretationNote explaining the judgment call',
      });
    }
  });
export type ProvenanceBinding = z.infer<typeof ProvenanceBindingSchema>;

export const UnsupportedSourceRuleSchema = z.strictObject({
  id: idSchema,
  documentId: idSchema,
  locator: ProvenanceLocatorSchema,
  summary: z.string().min(1).max(1000),
  reason: UnsupportedRuleReasonSchema,
  claimImpact: z.string().min(1).max(1000),
  excerpt: shortText.optional(),
  mitigation: z.string().min(1).max(1000).optional(),
});
export type UnsupportedSourceRule = z.infer<typeof UnsupportedSourceRuleSchema>;

export const AdapterProvenanceSchema = z.strictObject({
  sourceFormat: z.string().min(1).max(128),
  adapterVersion: z.string().min(1).max(128),
  upstreamRepository: shortText.optional(),
  upstreamRevision: z.string().min(1).max(128),
  sourceDigest: sha256Hex,
  translatedAt: InstantSchema.optional(),
  notes: z.string().min(1).max(2000).optional(),
});
export type AdapterProvenance = z.infer<typeof AdapterProvenanceSchema>;

export const ProvenanceManifestV1Schema = z.strictObject({
  provenanceVersion: z.literal(PROVENANCE_VERSION),
  claimId: idSchema.optional(),
  claimSpecDigest: sha256Hex,
  documents: z.array(ProvenanceDocumentSchema).min(1).max(64),
  bindings: z.array(ProvenanceBindingSchema).min(1).max(512),
  unsupportedRules: z.array(UnsupportedSourceRuleSchema).max(256).optional(),
  adapter: AdapterProvenanceSchema.optional(),
  notes: text.optional(),
});
export type ProvenanceManifestV1 = z.infer<typeof ProvenanceManifestV1Schema>;

export interface ProvenanceIssue {
  code: string;
  path: string;
  message: string;
}

export interface ProvenanceWarning {
  code: string;
  path: string;
  message: string;
}

export interface ProvenanceDocumentCheck {
  id: string;
  verificationMode: ProvenanceVerificationMode;
  status: 'REFERENCED_ONLY' | 'VERIFIED' | 'FAILED';
  localPath?: string;
  expectedDigest?: string;
  actualDigest?: string;
  sourceUri?: string;
  message?: string;
}

export interface ProvenanceCoverageReport {
  totalEvaluatedFields: number;
  boundFields: string[];
  unboundFields: string[];
  notApplicableFields: string[];
  derivations: Record<ProvenanceDerivation, number>;
  policyInterpretations: Array<{
    claimPath: string;
    documentId: string;
    interpretationNote?: string;
  }>;
  unsupportedRuleCount: number;
}

export interface ProvenanceValidationResult {
  valid: boolean;
  strictValid: boolean;
  provenanceVersion: typeof PROVENANCE_VERSION;
  claimStatus: 'VALID_SPEC' | 'DRAFT_SPEC' | 'INVALID_SPEC';
  claimSpecDigest: string;
  manifestDigest?: string;
  issues: ProvenanceIssue[];
  warnings: ProvenanceWarning[];
  coverage?: ProvenanceCoverageReport;
  documentChecks: ProvenanceDocumentCheck[];
}

export interface ValidateProvenanceOptions {
  rootDir?: string;
  allowDraft?: boolean;
}

export function normalizeSafeRelativePath(localPath: string): string {
  if (!localPath || /[\u0000-\u001f\u007f]/.test(localPath)) {
    throw new Error(
      `Invalid localPath "${localPath}": empty or contains control characters`,
    );
  }
  if (localPath.includes('\\')) {
    throw new Error(
      `Invalid localPath "${localPath}": must use POSIX forward slashes and stay relative`,
    );
  }
  if (
    localPath.startsWith('/') ||
    /^[A-Za-z]:/.test(localPath) ||
    /^[a-z][a-z0-9+.-]*:/i.test(localPath)
  ) {
    throw new Error(
      `Invalid localPath "${localPath}": absolute paths and URIs are forbidden`,
    );
  }
  const segments = localPath.split('/');
  if (
    segments.some(
      (segment) =>
        segment === '' ||
        segment === '.' ||
        segment === '..' ||
        segment.endsWith(' ') ||
        segment.endsWith('.'),
    )
  ) {
    throw new Error(
      `Invalid localPath "${localPath}": empty, ".", "..", or trailing-dot/space segments are forbidden`,
    );
  }
  return segments.join('/');
}

export function resolveSafeLocalPath(
  rootDir: string,
  localPath: string,
):
  | { ok: true; normalizedLocalPath: string; resolvedPath: string }
  | { ok: false; reason: string } {
  let normalized: string;
  try {
    normalized = normalizeSafeRelativePath(localPath);
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : 'Invalid localPath',
    };
  }
  let rootReal: string;
  try {
    rootReal = realpathSync(path.resolve(rootDir));
  } catch {
    return {
      ok: false,
      reason: `Verification root does not exist: ${rootDir}`,
    };
  }
  const candidate = path.resolve(rootReal, ...normalized.split('/'));
  const relFromRoot = path.relative(rootReal, candidate);
  if (
    !relFromRoot ||
    relFromRoot === '..' ||
    relFromRoot.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relFromRoot)
  ) {
    return {
      ok: false,
      reason: `localPath "${localPath}" escapes verification root`,
    };
  }
  if (!existsSync(candidate)) {
    return { ok: false, reason: `Local document not found: ${normalized}` };
  }
  let stat;
  let candidateReal: string;
  try {
    stat = lstatSync(candidate);
    candidateReal = realpathSync(candidate);
  } catch {
    return {
      ok: false,
      reason: `Unable to inspect local document: ${normalized}`,
    };
  }
  if (stat.isSymbolicLink()) {
    return {
      ok: false,
      reason: `Symbolic links are not permitted for content-verified documents: ${normalized}`,
    };
  }
  if (!stat.isFile()) {
    return {
      ok: false,
      reason: `Expected regular file at localPath: ${normalized}`,
    };
  }
  const relReal = path.relative(rootReal, candidateReal);
  if (
    !relReal ||
    relReal === '..' ||
    relReal.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relReal)
  ) {
    return {
      ok: false,
      reason: `Resolved realpath for "${localPath}" escapes verification root`,
    };
  }
  return {
    ok: true,
    normalizedLocalPath: normalized,
    resolvedPath: candidateReal,
  };
}

function sha256File(filePath: string): string {
  const hash = createHash('sha256');
  const fd = openSync(filePath, 'r');
  try {
    const fdStat = fstatSync(fd);
    if (!fdStat.isFile()) {
      throw new Error(`Expected regular file when opening: ${filePath}`);
    }
    if (fdStat.size > MAX_LOCAL_SOURCE_BYTES) {
      throw new Error(
        `Local document exceeds ${MAX_LOCAL_SOURCE_BYTES} byte limit`,
      );
    }
    const buffer = Buffer.alloc(65536);
    let total = 0;
    while (true) {
      const readBytes = readSync(fd, buffer, 0, buffer.length, null);
      if (readBytes === 0) break;
      total += readBytes;
      if (total > MAX_LOCAL_SOURCE_BYTES) {
        throw new Error(
          `Local document exceeds ${MAX_LOCAL_SOURCE_BYTES} byte limit`,
        );
      }
      hash.update(buffer.subarray(0, readBytes));
    }
    return hash.digest('hex');
  } finally {
    closeSync(fd);
  }
}

function bindingSortKey(binding: ProvenanceBinding): string {
  return [
    binding.claimPath,
    binding.documentId,
    binding.derivation,
    canonicalJson(binding.locator),
    binding.ruleId ?? '',
    binding.excerpt ?? '',
    binding.interpretationNote ?? '',
    binding.notes ?? '',
  ].join('\u0000');
}

export function canonicalProvenanceManifest(
  manifest: ProvenanceManifestV1,
): ProvenanceManifestV1 {
  const documents = [...manifest.documents]
    .map((doc) => ({
      ...doc,
      ...(doc.localPath !== undefined
        ? {
            localPath: (() => {
              try {
                return normalizeSafeRelativePath(doc.localPath);
              } catch {
                return doc.localPath;
              }
            })(),
          }
        : {}),
    }))
    .sort((a, b) => lexical(a.id, b.id));
  const bindings = [...manifest.bindings].sort((a, b) =>
    lexical(bindingSortKey(a), bindingSortKey(b)),
  );
  const unsupportedRules =
    manifest.unsupportedRules && manifest.unsupportedRules.length > 0
      ? [...manifest.unsupportedRules].sort((a, b) => lexical(a.id, b.id))
      : undefined;
  return {
    provenanceVersion: manifest.provenanceVersion,
    ...(manifest.claimId !== undefined ? { claimId: manifest.claimId } : {}),
    claimSpecDigest: manifest.claimSpecDigest,
    documents,
    bindings,
    ...(unsupportedRules !== undefined ? { unsupportedRules } : {}),
    ...(manifest.adapter !== undefined ? { adapter: manifest.adapter } : {}),
    ...(manifest.notes !== undefined ? { notes: manifest.notes } : {}),
  };
}

export function digestProvenanceManifest(
  manifest: ProvenanceManifestV1,
): string {
  return digest(canonicalProvenanceManifest(manifest));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function pointerCovered(
  targetPath: string,
  boundPaths: ReadonlySet<string>,
): boolean {
  return boundPaths.has(targetPath);
}

const REQUIRED_SCALAR_PATHS = [
  '/schemaVersion',
  '/id',
  '/title',
  '/reference/entityId',
  '/reference/entityName',
  '/reference/metricId',
  '/reference/metricName',
  '/reference/metricDefinition',
  '/reference/definitionId',
  '/reference/unit',
  '/reference/reportingPeriod/id',
  '/reference/reportingPeriod/start',
  '/reference/reportingPeriod/end',
  '/reference/reportingPeriod/calendar',
  '/condition/comparator',
  '/condition/strike',
  '/timing/observationStart',
  '/timing/observationEnd',
  '/timing/publicationDeadline',
  '/timing/determinationAt',
  '/timing/settlementAt',
  '/payout/currency',
  '/payout/yes',
  '/payout/no',
] as const;

const OPTIONAL_SCALAR_POLICIES = [
  'missingData',
  'latePublication',
  'sourceConflict',
  'corrections',
  'sourceReplacement',
  'metricDiscontinuation',
  'definitionDrift',
  'calendarChange',
  'corporateAction',
  'provisional',
  'units',
] as const;

export function analyzeProvenanceCoverage(
  claimInput: unknown,
  manifest: ProvenanceManifestV1,
): ProvenanceCoverageReport {
  const boundSet = new Set(
    manifest.bindings.map((binding) => binding.claimPath),
  );
  const activeTargets: string[] = [...REQUIRED_SCALAR_PATHS];
  const notApplicableFields: string[] = [];
  const obj = isPlainObject(claimInput) ? claimInput : {};

  if (obj.description !== undefined) activeTargets.push('/description');
  else notApplicableFields.push('/description');

  const sources = Array.isArray(obj.sources) ? obj.sources : [];
  if (sources.length === 0) {
    activeTargets.push('/sources');
  } else {
    for (let i = 0; i < sources.length; i++) {
      const source = sources[i];
      activeTargets.push(
        `/sources/${i}/id`,
        `/sources/${i}/name`,
        `/sources/${i}/priority`,
      );
      if (isPlainObject(source) && source.replaces !== undefined) {
        activeTargets.push(`/sources/${i}/replaces`);
      } else {
        notApplicableFields.push(`/sources/${i}/replaces`);
      }
      if (isPlainObject(source) && source.reference !== undefined) {
        activeTargets.push(`/sources/${i}/reference`);
      } else {
        notApplicableFields.push(`/sources/${i}/reference`);
      }
    }
  }

  const policies = isPlainObject(obj.policies) ? obj.policies : {};
  for (const policyName of OPTIONAL_SCALAR_POLICIES) {
    const p = `/policies/${policyName}`;
    if (policies[policyName] !== undefined) activeTargets.push(p);
    else notApplicableFields.push(p);
  }
  if (isPlainObject(policies.rounding)) {
    activeTargets.push(
      '/policies/rounding/decimalPlaces',
      '/policies/rounding/mode',
    );
  } else {
    notApplicableFields.push('/policies/rounding');
  }
  if (isPlainObject(policies.dispute)) {
    activeTargets.push(
      '/policies/dispute/processId',
      '/policies/dispute/description',
    );
    if (policies.dispute.reference !== undefined) {
      activeTargets.push('/policies/dispute/reference');
    } else {
      notApplicableFields.push('/policies/dispute/reference');
    }
  } else {
    notApplicableFields.push('/policies/dispute');
  }

  const boundFields: string[] = [];
  const unboundFields: string[] = [];
  for (const target of activeTargets) {
    if (pointerCovered(target, boundSet)) boundFields.push(target);
    else unboundFields.push(target);
  }

  const derivations: Record<ProvenanceDerivation, number> = {
    DIRECT: 0,
    NORMALIZED: 0,
    DERIVED: 0,
    POLICY_INTERPRETATION: 0,
  };
  const policyInterpretations: ProvenanceCoverageReport['policyInterpretations'] =
    [];
  for (const binding of manifest.bindings) {
    derivations[binding.derivation] += 1;
    if (binding.derivation === 'POLICY_INTERPRETATION') {
      policyInterpretations.push({
        claimPath: binding.claimPath,
        documentId: binding.documentId,
        ...(binding.interpretationNote !== undefined
          ? { interpretationNote: binding.interpretationNote }
          : {}),
      });
    }
  }

  return {
    totalEvaluatedFields: activeTargets.length,
    boundFields,
    unboundFields,
    notApplicableFields,
    derivations,
    policyInterpretations,
    unsupportedRuleCount: manifest.unsupportedRules?.length ?? 0,
  };
}

export function validateProvenanceManifest(
  claimInput: unknown,
  manifestInput: unknown,
  options: ValidateProvenanceOptions = {},
): ProvenanceValidationResult {
  const issues: ProvenanceIssue[] = [];
  const warnings: ProvenanceWarning[] = [];
  const documentChecks: ProvenanceDocumentCheck[] = [];
  const allowDraft = options.allowDraft ?? false;
  const rootDir = options.rootDir ?? process.cwd();

  const addIssue = (code: string, issuePath: string, message: string) =>
    issues.push({ code, path: issuePath, message });

  if (!isPlainObject(claimInput)) {
    addIssue('PROV001', 'claim', 'Claim input must be a JSON object');
    return {
      valid: false,
      strictValid: false,
      provenanceVersion: PROVENANCE_VERSION,
      claimStatus: 'INVALID_SPEC',
      claimSpecDigest: digest(claimInput),
      issues,
      warnings,
      documentChecks,
    };
  }

  const claimValidation = validateClaim(claimInput);
  let claimStatus: 'VALID_SPEC' | 'DRAFT_SPEC' | 'INVALID_SPEC';
  let expectedClaimDigest: string;
  if (claimValidation.valid) {
    claimStatus = 'VALID_SPEC';
    expectedClaimDigest = digestClaimSpec(claimValidation.spec as ClaimSpecV1);
  } else {
    expectedClaimDigest = digest(claimInput);
    if (allowDraft) {
      claimStatus = 'DRAFT_SPEC';
      warnings.push({
        code: 'PROV_W001',
        path: 'claim',
        message: `Claim input is an incomplete draft (${claimValidation.issues.length} ClaimSpecV1 validation issue(s)); strict provenance verification will fail until ClaimSpecV1 is complete.`,
      });
    } else {
      claimStatus = 'INVALID_SPEC';
      for (const issue of claimValidation.issues) {
        addIssue(
          'PROV001',
          `claim.${issue.path}`,
          `${issue.code}: ${issue.message}`,
        );
      }
    }
  }

  const parsedManifest = ProvenanceManifestV1Schema.safeParse(manifestInput);
  if (!parsedManifest.success) {
    for (const issue of parsedManifest.error.issues) {
      addIssue('PROV002', `manifest.${issue.path.join('.')}`, issue.message);
    }
    return {
      valid: false,
      strictValid: false,
      provenanceVersion: PROVENANCE_VERSION,
      claimStatus,
      claimSpecDigest: expectedClaimDigest,
      issues,
      warnings,
      documentChecks,
    };
  }

  const manifest = parsedManifest.data;
  const manifestDigest = digestProvenanceManifest(manifest);

  if (manifest.claimSpecDigest !== expectedClaimDigest) {
    addIssue(
      'PROV003',
      'manifest.claimSpecDigest',
      `claimSpecDigest mismatch: expected ${expectedClaimDigest}, got ${manifest.claimSpecDigest}`,
    );
  }

  const rawClaimId =
    typeof claimInput.id === 'string' ? claimInput.id : undefined;
  if (
    manifest.claimId !== undefined &&
    rawClaimId !== undefined &&
    manifest.claimId !== rawClaimId
  ) {
    addIssue(
      'PROV004',
      'manifest.claimId',
      `manifest.claimId "${manifest.claimId}" does not match claim.id "${rawClaimId}"`,
    );
  }

  const docIds = new Set<string>();
  const localPaths = new Set<string>();
  const urisSeen = new Map<string, ProvenanceDocument>();

  for (let i = 0; i < manifest.documents.length; i++) {
    const doc = manifest.documents[i]!;
    if (docIds.has(doc.id)) {
      addIssue(
        'PROV005',
        `manifest.documents.${i}.id`,
        `Duplicate document id "${doc.id}"`,
      );
    }
    docIds.add(doc.id);

    if (doc.sourceUri !== undefined) {
      const prior = urisSeen.get(doc.sourceUri);
      if (prior) {
        addIssue(
          'PROV006',
          `manifest.documents.${i}.sourceUri`,
          `Duplicate sourceUri "${doc.sourceUri}" already declared by document "${prior.id}"`,
        );
      } else {
        urisSeen.set(doc.sourceUri, doc);
      }
    }

    if (doc.verificationMode === 'referenced') {
      documentChecks.push({
        id: doc.id,
        verificationMode: 'referenced',
        status: 'REFERENCED_ONLY',
        ...(doc.sourceUri !== undefined ? { sourceUri: doc.sourceUri } : {}),
        message: 'External reference only; local bytes are not verified',
      });
      warnings.push({
        code: 'PROV_W002',
        path: `manifest.documents.${i}`,
        message: `Document "${doc.id}" is referenced-only (${doc.sourceUri ?? 'no URI'}); source content bytes were not locally SHA-256 verified.`,
      });
      continue;
    }

    const safe = resolveSafeLocalPath(rootDir, doc.localPath!);
    if (!safe.ok) {
      addIssue('PROV007', `manifest.documents.${i}.localPath`, safe.reason);
      documentChecks.push({
        id: doc.id,
        verificationMode: 'content-verified',
        status: 'FAILED',
        ...(doc.localPath !== undefined ? { localPath: doc.localPath } : {}),
        ...(doc.contentDigest !== undefined
          ? { expectedDigest: doc.contentDigest }
          : {}),
        message: safe.reason,
      });
      continue;
    }

    if (localPaths.has(safe.normalizedLocalPath)) {
      addIssue(
        'PROV008',
        `manifest.documents.${i}.localPath`,
        `Duplicate localPath "${safe.normalizedLocalPath}" across documents`,
      );
    }
    localPaths.add(safe.normalizedLocalPath);

    let actualDigest: string;
    try {
      actualDigest = sha256File(safe.resolvedPath);
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : 'Unable to hash local document';
      addIssue('PROV009', `manifest.documents.${i}.localPath`, msg);
      documentChecks.push({
        id: doc.id,
        verificationMode: 'content-verified',
        status: 'FAILED',
        localPath: safe.normalizedLocalPath,
        ...(doc.contentDigest !== undefined
          ? { expectedDigest: doc.contentDigest }
          : {}),
        message: msg,
      });
      continue;
    }

    if (actualDigest !== doc.contentDigest) {
      const msg = `Content digest mismatch for "${safe.normalizedLocalPath}": expected ${doc.contentDigest}, got ${actualDigest}`;
      addIssue('PROV010', `manifest.documents.${i}.contentDigest`, msg);
      documentChecks.push({
        id: doc.id,
        verificationMode: 'content-verified',
        status: 'FAILED',
        localPath: safe.normalizedLocalPath,
        ...(doc.contentDigest !== undefined
          ? { expectedDigest: doc.contentDigest }
          : {}),
        actualDigest,
        message: msg,
      });
      continue;
    }

    documentChecks.push({
      id: doc.id,
      verificationMode: 'content-verified',
      status: 'VERIFIED',
      localPath: safe.normalizedLocalPath,
      ...(doc.contentDigest !== undefined
        ? { expectedDigest: doc.contentDigest }
        : {}),
      actualDigest,
    });
  }

  const bindingSignatures = new Set<string>();
  for (let i = 0; i < manifest.bindings.length; i++) {
    const binding = manifest.bindings[i]!;
    if (!docIds.has(binding.documentId)) {
      addIssue(
        'PROV011',
        `manifest.bindings.${i}.documentId`,
        `Binding references unknown documentId "${binding.documentId}"`,
      );
    }
    const target = resolveJsonPointer(claimInput, binding.claimPath);
    if (!target.found) {
      addIssue('PROV012', `manifest.bindings.${i}.claimPath`, target.reason);
    }
    const sig = `${binding.claimPath}\u0000${binding.documentId}\u0000${canonicalJson(binding.locator)}`;
    if (bindingSignatures.has(sig)) {
      addIssue(
        'PROV013',
        `manifest.bindings.${i}`,
        `Duplicate or conflicting provenance binding for "${binding.claimPath}" -> "${binding.documentId}"`,
      );
    }
    bindingSignatures.add(sig);
  }

  const ruleIds = new Set<string>();
  const unsupported = manifest.unsupportedRules ?? [];
  for (let i = 0; i < unsupported.length; i++) {
    const rule = unsupported[i]!;
    if (ruleIds.has(rule.id)) {
      addIssue(
        'PROV014',
        `manifest.unsupportedRules.${i}.id`,
        `Duplicate unsupported rule id "${rule.id}"`,
      );
    }
    ruleIds.add(rule.id);
    if (!docIds.has(rule.documentId)) {
      addIssue(
        'PROV015',
        `manifest.unsupportedRules.${i}.documentId`,
        `Unsupported rule "${rule.id}" references unknown documentId "${rule.documentId}"`,
      );
    }
  }

  const coverage = analyzeProvenanceCoverage(claimInput, manifest);
  if (coverage.derivations.POLICY_INTERPRETATION > 0) {
    warnings.push({
      code: 'PROV_W003',
      path: 'manifest.bindings',
      message: `${coverage.derivations.POLICY_INTERPRETATION} field binding(s) marked POLICY_INTERPRETATION; review interpretationNote before relying on automated normalization.`,
    });
  }
  if (coverage.unboundFields.length > 0) {
    warnings.push({
      code: 'PROV_W004',
      path: 'coverage.unboundFields',
      message: `${coverage.unboundFields.length} active ClaimSpec field(s) have no provenance binding.`,
    });
  }

  const valid = issues.length === 0;
  const strictValid =
    valid &&
    claimStatus === 'VALID_SPEC' &&
    coverage.unboundFields.length === 0;

  return {
    valid,
    strictValid,
    provenanceVersion: PROVENANCE_VERSION,
    claimStatus,
    claimSpecDigest: expectedClaimDigest,
    manifestDigest,
    issues,
    warnings,
    coverage,
    documentChecks,
  };
}

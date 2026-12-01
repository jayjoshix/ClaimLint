#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, rename, stat, unlink } from 'node:fs/promises';
import { dirname, join, resolve as resolvePath } from 'node:path';
import { parseArgs } from 'node:util';
import { checkClaim, PROPERTY_IDS, type CheckReport } from './check.js';
import { runConformance, type ConformanceReport } from './conformance.js';
import {
  analyzeImpact,
  replayImpactWitness,
  type ImpactAnalysisReport,
  type ReplayWitnessResult,
} from './impact.js';
import {
  validateProvenanceManifest,
  type ProvenanceValidationResult,
} from './provenance.js';
import {
  ENGINE_VERSION,
  EvidenceSetSchema,
  EvaluationContextSchema,
  type PropertyId,
  type ResolutionResult,
} from './model.js';
import { resolve } from './resolver.js';
import { compareTime } from './time.js';
import { validateClaim } from './validation.js';

const MAX_INPUT_BYTES = 8 * 1024 * 1024;
const MAX_JSON_DEPTH = 512;
const HELP = `ClaimLint ${ENGINE_VERSION}

Usage:
  claimlint validate <claim-file> [--format text|json]
  claimlint resolve <claim-file> --evidence <file> --as-of <timestamp>
    [--settlement-at <timestamp>] [--format text|json]
  claimlint check <claim-file> [--runs <n>] [--seed <n>]
    [--property <ID> --path <shrink-path>] [--format text|json]
  claimlint conformance [--case <id>] [--format text|json] [--json]
  claimlint provenance verify <claim-file> <manifest-file> [--strict]
    [--allow-draft] [--root <dir>] [--format text|json]
  claimlint impact <old-claim> <new-claim> [--runs <n>] [--seed <n>]
    [--stateful] [--deep] [--old-provenance <file> --new-provenance <file>]
    [--witness-out <file>] [--root <dir>] [--format text|json]
  claimlint impact replay <witness-file> <old-claim> <new-claim>
    [--format text|json]

Defaults: 1,000 runs per check property (seed 18472941); 400 snapshot + 80 stateful
          runs per impact comparison (seed 20261128); text output.
Timestamps require an explicit UTC offset. Inputs are limited to 8 MiB each.
Exit codes: 0 defined execution, no counterexample, conformance pass, replay confirmed, or no semantic change;
            1 semantic finding, provenance failure, replay mismatch, or impact semantic difference found (expected result, not a process error);
            2 invalid input, configuration, unsupported comparison, or tool failure.
Passing checks are not a formal proof of settlement correctness or equivalence.
`;

class InputError extends Error {}

/** Render supplied labels as data, including terminal and bidirectional controls. */
function display(value: string): string {
  return value.replace(
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    (character) =>
      `\\u${character.codePointAt(0)!.toString(16).padStart(4, '0')}`,
  );
}

function assertJsonDepthWithinLimit(raw: string, path: string): void {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (code === 0x5c /* \\ */) {
        escaped = true;
      } else if (code === 0x22 /* " */) {
        inString = false;
      }
      continue;
    }
    if (code === 0x22 /* " */) {
      inString = true;
    } else if (code === 0x7b /* { */ || code === 0x5b /* [ */) {
      depth += 1;
      if (depth > MAX_JSON_DEPTH) {
        throw new InputError(
          `JSON nesting exceeds the ${MAX_JSON_DEPTH}-level limit: ${path}`,
        );
      }
    } else if (code === 0x7d /* } */ || code === 0x5d /* ] */) {
      if (depth > 0) depth -= 1;
    }
  }
}

function findDuplicateJsonKey(raw: string): string | undefined {
  let i = 0;
  const n = raw.length;
  const stack: Array<Set<string> | null> = [];
  let expectKey = false;

  const skipWs = (): void => {
    while (i < n) {
      const c = raw.charCodeAt(i);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) i++;
      else break;
    }
  };

  while (i < n) {
    skipWs();
    if (i >= n) break;
    const c = raw.charCodeAt(i);
    if (c === 0x7b /* { */) {
      stack.push(new Set<string>());
      i++;
      skipWs();
      expectKey = raw.charCodeAt(i) !== 0x7d;
    } else if (c === 0x7d /* } */) {
      stack.pop();
      i++;
      expectKey = false;
    } else if (c === 0x5b /* [ */) {
      stack.push(null);
      i++;
      expectKey = false;
    } else if (c === 0x5d /* ] */) {
      stack.pop();
      i++;
      expectKey = false;
    } else if (c === 0x2c /* , */) {
      i++;
      expectKey = stack.length > 0 && stack[stack.length - 1] !== null;
    } else if (c === 0x3a /* : */) {
      i++;
      expectKey = false;
    } else if (c === 0x22 /* " */) {
      const start = i;
      i++;
      let escaped = false;
      while (i < n) {
        const sc = raw.charCodeAt(i++);
        if (escaped) {
          escaped = false;
        } else if (sc === 0x5c /* \\ */) {
          escaped = true;
        } else if (sc === 0x22 /* " */) {
          break;
        }
      }
      if (expectKey) {
        const current = stack[stack.length - 1];
        if (current) {
          const key = JSON.parse(raw.slice(start, i)) as string;
          if (current.has(key)) return key;
          current.add(key);
        }
      }
      expectKey = false;
    } else {
      i++;
      while (i < n) {
        const tc = raw.charCodeAt(i);
        if (
          tc === 0x20 ||
          tc === 0x09 ||
          tc === 0x0a ||
          tc === 0x0d ||
          tc === 0x2c ||
          tc === 0x7d ||
          tc === 0x5d ||
          tc === 0x3a
        ) {
          break;
        }
        i++;
      }
      expectKey = false;
    }
  }
  return undefined;
}

async function readJson(path: string): Promise<unknown> {
  if (path.includes('\0')) {
    throw new InputError('Invalid file path: NUL byte is not allowed');
  }
  const preStat = await stat(path);
  if (!preStat.isFile()) {
    throw new InputError(`Expected a regular file: ${path}`);
  }
  if (preStat.size > MAX_INPUT_BYTES) {
    throw new InputError(`Input exceeds the 8 MiB limit: ${path}`);
  }
  const handle = await open(path, 'r');
  try {
    const fileStat = await handle.stat();
    if (!fileStat.isFile()) {
      throw new InputError(`Expected a regular file: ${path}`);
    }
    if (fileStat.size > MAX_INPUT_BYTES) {
      throw new InputError(`Input exceeds the 8 MiB limit: ${path}`);
    }
    const initialCapacity = Math.min(
      Math.max(fileStat.size + 1, 4096),
      MAX_INPUT_BYTES + 1,
    );
    let buffer = Buffer.allocUnsafe(initialCapacity);
    let size = 0;
    while (size <= MAX_INPUT_BYTES) {
      if (size === buffer.length) {
        const nextLength = Math.min(buffer.length * 2, MAX_INPUT_BYTES + 1);
        const grown = Buffer.allocUnsafe(nextLength);
        buffer.copy(grown, 0, 0, size);
        buffer = grown;
      }
      const { bytesRead } = await handle.read(
        buffer,
        size,
        buffer.length - size,
        null,
      );
      if (bytesRead === 0) break;
      size += bytesRead;
    }
    if (size > MAX_INPUT_BYTES) {
      throw new InputError(`Input exceeds the 8 MiB limit: ${path}`);
    }
    const raw = buffer.subarray(0, size).toString('utf8');
    assertJsonDepthWithinLimit(raw, path);
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      throw new InputError(`Invalid JSON: ${path}`);
    }
    const duplicateKey = findDuplicateJsonKey(raw);
    if (duplicateKey !== undefined) {
      const label =
        duplicateKey.length > 64
          ? `${duplicateKey.slice(0, 64)}...`
          : duplicateKey;
      throw new InputError(
        `Duplicate JSON object key ${JSON.stringify(label)} in: ${path}`,
      );
    }
    return parsed;
  } finally {
    await handle.close();
  }
}

async function assertWritableTargetFile(
  targetPath: string,
  flagName: string,
): Promise<{ resolvedTarget: string; parentDir: string }> {
  if (targetPath.length === 0 || targetPath.includes('\0')) {
    throw new InputError(`${flagName} requires a valid non-empty file path`);
  }
  const resolvedTarget = resolvePath(targetPath);
  const parentDir = dirname(resolvedTarget);
  let parentStat;
  try {
    parentStat = await stat(parentDir);
  } catch {
    throw new InputError(
      `${flagName} parent directory does not exist: ${parentDir}`,
    );
  }
  if (!parentStat.isDirectory()) {
    throw new InputError(
      `${flagName} parent path is not a directory: ${parentDir}`,
    );
  }
  try {
    const targetStat = await lstat(resolvedTarget);
    if (targetStat.isSymbolicLink()) {
      throw new InputError(
        `Refusing to write ${flagName} through a symlink: ${targetPath}`,
      );
    }
    if (!targetStat.isFile()) {
      throw new InputError(
        `${flagName} target must be a regular file path: ${targetPath}`,
      );
    }
  } catch (error) {
    if (!(
      error !== null &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'ENOENT'
    )) {
      throw error;
    }
  }
  return { resolvedTarget, parentDir };
}

async function atomicWriteTextFile(
  targetPath: string,
  content: string,
  flagName: string,
): Promise<void> {
  const { resolvedTarget, parentDir } = await assertWritableTargetFile(
    targetPath,
    flagName,
  );
  const tempPath = join(
    parentDir,
    `.claimlint-${process.pid}-${randomBytes(6).toString('hex')}.tmp`,
  );
  const handle = await open(
    tempPath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
    0o644,
  );
  try {
    try {
      await handle.writeFile(content, 'utf8');
      await handle.sync().catch(() => {});
    } finally {
      await handle.close();
    }
    await assertWritableTargetFile(targetPath, flagName);
    await rename(tempPath, resolvedTarget);
  } catch (error) {
    await unlink(tempPath).catch(() => {});
    throw error;
  }
}

function integer(value: string | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  if (!/^-?\d+$/.test(value))
    throw new InputError(`${name} must be an integer`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed))
    throw new InputError(`${name} must be a safe integer`);
  return parsed;
}

function formatResolution(result: ResolutionResult): string {
  const lines = [
    `ClaimLint ${result.engineVersion}`,
    `Resolution: ${result.status}`,
    `Terminal financial determination: ${result.terminal ? 'yes' : 'no'}`,
    `Reasons: ${result.reasonCodes.join(', ')}`,
  ];
  if (result.payout)
    lines.push(`Payout: ${result.payout.amount} ${result.payout.currency}`);
  if (result.reviewProcessId)
    lines.push(`Review process: ${result.reviewProcessId}`);
  lines.push(
    `Evidence used: ${result.evidenceUsed.join(', ') || '(none)'}`,
    '',
    'Trace:',
    ...result.trace.map(
      (step) => `  ${step.code} ${JSON.stringify(step.data)}`,
    ),
  );
  return lines.join('\n');
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function summarizeCounterexample(value: unknown): string[] {
  const captured = object(value);
  if (!captured) return [];
  const inputs = Array.isArray(captured.inputs)
    ? captured.inputs.map(object).filter((input) => input !== undefined)
    : [captured];
  const outputs = Array.isArray(captured.results)
    ? captured.results.map(object).filter((result) => result !== undefined)
    : [object(captured.result), object(captured.comparisonResult)].filter(
        (result) => result !== undefined,
      );
  const lines: string[] = [];
  const times = inputs
    .map((input) => object(input.context)?.asOf)
    .filter((time): time is string => typeof time === 'string');
  if (times.length) lines.push(`Evaluation as-of: ${times.join(' -> ')}`);
  const evidence = object(inputs[0]?.evidence);
  if (evidence) {
    const observations = Array.isArray(evidence.observations)
      ? evidence.observations.length
      : 0;
    const events = Array.isArray(evidence.events) ? evidence.events.length : 0;
    lines.push(
      `Supplied evidence: ${observations} observations; ${events} world events`,
    );
  }
  const decisions = outputs.map((result) => {
    const status =
      typeof result.status === 'string' ? result.status : 'unknown';
    const reasons = Array.isArray(result.reasonCodes)
      ? result.reasonCodes.filter(
          (reason): reason is string => typeof reason === 'string',
        )
      : [];
    return `${status}${reasons.length ? ` (${reasons.join(', ')})` : ''}`;
  });
  if (decisions.length) lines.push(`Resolver: ${decisions.join(' -> ')}`);
  return lines;
}

function formatCheck(report: CheckReport): string {
  const lines = [
    `ClaimLint ${report.engineVersion}`,
    `Claim: ${display(report.title ?? report.claimId ?? '(invalid specification)')}`,
    `Specification: ${report.validation.valid ? 'VALID' : 'INVALID'}`,
  ];
  for (const issue of report.validation.issues)
    lines.push(
      `  ${issue.code} ${display(issue.path)}: ${display(issue.message)}`,
    );
  if (report.namedScenarios.length) {
    lines.push('', 'Named adversarial scenarios:');
    for (const scenario of report.namedScenarios) {
      const outcome = scenario.resolution
        ? scenario.comparisonResolution &&
          scenario.comparisonResolution.status !== scenario.resolution.status
          ? `${scenario.resolution.status} -> ${scenario.comparisonResolution.status}`
          : scenario.resolution.status
        : undefined;
      lines.push(
        `  ${scenario.status.padEnd(14)} ${scenario.id}${outcome ? ` => ${outcome}` : ''}`,
      );
    }
  }
  lines.push(
    '',
    `Generated property cases: ${report.generated.executedRuns} executed across ${report.generated.checks.length} properties`,
    `Runs requested per property: ${report.generated.requestedRuns}`,
    `Seed: ${report.generated.seed}`,
    `Specification SHA-256: ${report.specDigest}`,
  );
  for (const property of report.generated.checks) {
    lines.push(
      `  ${property.status} ${property.propertyId}: ${property.runs} runs`,
    );
    if (property.path !== undefined)
      lines.push(
        `    Replay: --seed ${property.seed} --property ${property.propertyId} --path ${property.path}`,
      );
    if (property.counterexample !== undefined)
      lines.push(
        ...summarizeCounterexample(property.counterexample).map(
          (line) => `    ${line}`,
        ),
      );
    if (property.error) lines.push(`    ${property.error}`);
  }
  if (report.findings.length) {
    const representative =
      report.findings.find(
        (finding) => finding.scenarioId === 'missing-publication',
      ) ??
      report.findings.find(
        (finding) => finding.scenarioId && finding.counterexample !== undefined,
      );
    if (representative) {
      lines.push(
        '',
        `Counterexample: ${representative.scenarioId}`,
        ...summarizeCounterexample(representative.counterexample).map(
          (line) => `  ${line}`,
        ),
      );
    }
    lines.push('', 'Findings:');
    for (const finding of report.findings) {
      lines.push(
        `  ${finding.severity} ${finding.code} ${finding.summary}${finding.scenarioId ? ` [${finding.scenarioId}]` : ''}`,
        `    ${finding.explanation}`,
      );
      if (finding.remediation) lines.push(`    Action: ${finding.remediation}`);
    }
    lines.push(
      'Use --format json for complete counterexample inputs and traces.',
    );
  }
  lines.push(
    '',
    `VERDICT: ${report.verdict.replaceAll('_', ' ')}`,
    report.disclaimer,
  );
  return lines.join('\n');
}

function formatConformance(report: ConformanceReport): string {
  const lines = [
    `ClaimLint conformance v1 (corpus ${report.corpusVersion}, engine ${report.engineVersion})`,
    '',
  ];
  for (const item of report.results) {
    lines.push(`${item.status} ${item.id}`);
    for (const failure of item.failures) lines.push(`  ${display(failure)}`);
  }
  lines.push('', `${report.passed} passed`, `${report.failed} failed`);
  return lines.join('\n');
}

function formatProvenance(
  report: ProvenanceValidationResult,
  strict: boolean,
): string {
  const passed = strict ? report.strictValid : report.valid;
  const lines = [
    `ClaimLint provenance v${report.provenanceVersion} (engine ${ENGINE_VERSION})`,
    `Mode: ${strict ? 'strict' : 'standard'}`,
    `Claim status: ${report.claimStatus}`,
    `Claim SHA-256: ${report.claimSpecDigest}`,
    ...(report.manifestDigest
      ? [`Manifest SHA-256: ${report.manifestDigest}`]
      : []),
    `Validation: ${passed ? 'PASS' : 'FAIL'}`,
  ];
  if (report.documentChecks.length > 0) {
    lines.push('', 'Documents:');
    for (const doc of report.documentChecks) {
      const target = doc.localPath ?? doc.sourceUri ?? '';
      lines.push(
        `  ${doc.status.padEnd(16)} ${doc.id} (${doc.verificationMode})${target ? ` => ${display(target)}` : ''}`,
      );
      if (doc.message && doc.status === 'FAILED') {
        lines.push(`    ${display(doc.message)}`);
      }
    }
  }
  if (report.coverage) {
    const c = report.coverage;
    lines.push(
      '',
      `Coverage: ${c.boundFields.length}/${c.totalEvaluatedFields} active fields bound (${c.unboundFields.length} unbound, ${c.notApplicableFields.length} not applicable)`,
      `Derivations: DIRECT=${c.derivations.DIRECT}, NORMALIZED=${c.derivations.NORMALIZED}, DERIVED=${c.derivations.DERIVED}, POLICY_INTERPRETATION=${c.derivations.POLICY_INTERPRETATION}`,
      `Unsupported source rules recorded: ${c.unsupportedRuleCount}`,
    );
    if (c.unboundFields.length > 0) {
      lines.push('  Unbound fields:');
      for (const field of c.unboundFields)
        lines.push(`    - ${display(field)}`);
    }
  }
  if (report.issues.length > 0) {
    lines.push('', 'Issues:');
    for (const issue of report.issues) {
      lines.push(
        `  ${issue.code} ${display(issue.path)}: ${display(issue.message)}`,
      );
    }
  }
  if (report.warnings.length > 0) {
    lines.push('', 'Warnings:');
    for (const warning of report.warnings) {
      lines.push(
        `  ${warning.code} ${display(warning.path)}: ${display(warning.message)}`,
      );
    }
  }
  return lines.join('\n');
}

function formatImpact(report: ImpactAnalysisReport): string {
  const lines = [
    `ClaimLint impact v${report.formatVersion} (engine ${ENGINE_VERSION})`,
  ];
  if (
    report.status === 'INVALID_COMPARISON' ||
    report.status === 'UNSUPPORTED_COMPARISON'
  ) {
    lines.push('', `Status: ${report.status}`);
    for (const issue of report.issues ?? []) {
      lines.push(
        `  [${issue.side}] ${issue.code} ${display(issue.path)}: ${display(issue.message)}`,
      );
    }
    return lines.join('\n');
  }

  if (
    report.status === 'NO_SEMANTIC_SPEC_CHANGE' ||
    report.status === 'NO_DIFFERENCE_FOUND_IN_SEARCH'
  ) {
    lines.push(
      '',
      report.status === 'NO_SEMANTIC_SPEC_CHANGE'
        ? 'NO SEMANTIC SPEC CHANGE'
        : 'NO DISTINGUISHING WITNESS FOUND IN SEARCH',
      `Old digest: ${report.oldSpecDigest ?? 'n/a'}`,
      `New digest: ${report.newSpecDigest ?? 'n/a'}`,
      `Semantic projection identical: ${String(report.identicalSemanticProjection)}`,
      `Canonical spec identical: ${String(report.identicalCanonicalSpec)}`,
      `Structural deltas: ${report.structuralDelta.length}`,
      `Cosmetic changes: ${report.cosmeticChanges.length}`,
      `Seed: ${report.seed}`,
      `Snapshot runs: ${report.coverage.directedSnapshotProbes + report.coverage.generatedSnapshotRuns} (${report.coverage.directedSnapshotProbes} directed, ${report.coverage.generatedSnapshotRuns} generated)`,
      `Stateful runs: ${report.coverage.statefulRuns} (${report.coverage.statefulCheckpointsEvaluated} checkpoints)`,
      `Search profile: ${report.searchProfile}`,
      `Coverage categories: ${report.coverage.exercisedCategories.join(', ') || 'none'}`,
    );
    if (report.provenanceSummary.provided) {
      lines.push(
        `Provenance changed: ${String(report.provenanceSummary.provenanceChanged)}`,
        `Provenance relation: ${report.provenanceSummary.relation ?? 'COMPARED'} (${display(report.provenanceSummary.note)})`,
      );
    }
    lines.push('', report.disclaimer);
    return lines.join('\n');
  }

  const w = report.witness!;
  const formatSem = (
    label: string,
    r: ImpactAnalysisReport['witness'] extends infer T
      ? T extends { oldResult: infer R }
        ? R
        : never
      : never,
  ) => {
    const out = [
      `${label}`,
      `  ${r.status}`,
      `  terminal=${String(r.terminal)}`,
    ];
    if (r.payout) out.push(`  payout=${r.payout.amount} ${r.payout.currency}`);
    if (r.reviewProcessId)
      out.push(`  reviewProcessId=${display(r.reviewProcessId)}`);
    out.push(`  reasonCodes=${r.reasonCodes.join(', ')}`);
    out.push(`  evidenceUsed=${r.evidenceUsed.join(', ') || 'none'}`);
    return out;
  };

  lines.push(
    '',
    'SEMANTIC DIFFERENCE FOUND',
    '',
    'Primary impact',
    `  ${w.primaryImpact}`,
    `All impact classes: ${w.impactClasses.join(', ')}`,
    '',
    ...formatSem('Old result', w.oldResult),
    '',
    ...formatSem('New result', w.newResult),
    '',
    `Distinguishing history (${w.searchMode}, ${w.shrink.minimality})`,
  );

  if (w.history.commands && w.history.commands.length > 0) {
    for (let i = 0; i < w.history.commands.length; i++) {
      lines.push(`  ${i + 1}. ${display(w.history.commands[i]!.summary)}`);
    }
  } else {
    for (const obs of w.history.evidence.observations) {
      lines.push(
        `  - obs ${display(obs.id)}: source=${display(obs.sourceId)} value=${display(obs.value)} ${obs.unit} (${obs.status}) pub=${obs.publishedAt} avail=${obs.availableAt}${obs.revises ? ` revises=${display(obs.revises)}` : ''}`,
      );
    }
    for (const evt of w.history.evidence.events) {
      lines.push(
        `  - event ${display(evt.id)}: ${evt.type} source=${display(evt.sourceId)} occurred=${evt.occurredAt} avail=${evt.availableAt}`,
      );
    }
    lines.push(
      `  - context: asOf=${w.history.context.asOf}${w.history.context.settlementAttemptAt ? ` settlementAttemptAt=${w.history.context.settlementAttemptAt}` : ''}`,
    );
  }

  lines.push('', 'Relevant rule changes (witness-relative)');
  for (const delta of w.deltaReduction.relevantForThisWitness) {
    lines.push(
      `  ${display(delta.path)} (${delta.category})`,
      `    old: ${display(JSON.stringify(delta.oldValue))}`,
      `    new: ${display(JSON.stringify(delta.newValue))}`,
    );
  }
  if (w.deltaReduction.undetermined.length > 0) {
    lines.push(
      `Undetermined (coupled static constraint prevented isolated replay): ${w.deltaReduction.undetermined.map((d) => display(d.path)).join(', ')}`,
    );
  }
  if (w.deltaReduction.irrelevantForThisWitness.length > 0) {
    lines.push(
      `Other changed fields not required for this witness: ${w.deltaReduction.irrelevantForThisWitness.map((d) => display(d.path)).join(', ')}`,
    );
  }

  if (w.provenanceAttribution && w.provenanceAttribution.length > 0) {
    lines.push('', 'Associated source-rule bindings');
    const fmtDoc = (doc?: {
      id: string;
      title: string;
      version?: string;
      localPath?: string;
      sourceUri?: string;
      contentDigest?: string;
    }) => {
      if (!doc) return '';
      const parts = [doc.title];
      if (doc.version) parts.push(`v${doc.version}`);
      if (doc.localPath) parts.push(doc.localPath);
      else if (doc.sourceUri) parts.push(doc.sourceUri);
      if (doc.contentDigest)
        parts.push(`sha256:${doc.contentDigest.slice(0, 12)}`);
      return ` [${parts.map(display).join(', ')}]`;
    };
    for (const pair of w.provenanceAttribution) {
      lines.push(`  ${display(pair.claimPath)}`);
      for (const entry of pair.associatedSourceBindings.old) {
        lines.push(
          `    OLD: doc=${display(entry.binding.documentId)}${fmtDoc(entry.document)} deriv=${entry.binding.derivation} loc=${display(JSON.stringify(entry.binding.locator))}`,
        );
      }
      for (const entry of pair.associatedSourceBindings.new) {
        lines.push(
          `    NEW: doc=${display(entry.binding.documentId)}${fmtDoc(entry.document)} deriv=${entry.binding.derivation} loc=${display(JSON.stringify(entry.binding.locator))}`,
        );
      }
    }
  }

  lines.push(
    '',
    'Independent confirmation',
    `  ${w.referenceVerification.verified ? 'TypeScript and Python confirmed' : 'TypeScript only (use repository adversarial/impact-reference.ts for independent Python verification)'}`,
  );
  return lines.join('\n');
}

function formatImpactReplay(result: ReplayWitnessResult): string {
  const lines = [
    `ClaimLint impact replay (engine ${ENGINE_VERSION})`,
    `Status: ${result.status}`,
  ];
  if (result.primaryImpact) {
    lines.push(
      `Primary impact: ${result.primaryImpact}`,
      `Impact classes: ${(result.impactClasses ?? []).join(', ')}`,
    );
  }
  for (const failure of result.failures) {
    lines.push(`  FAIL: ${display(failure)}`);
  }
  return lines.join('\n');
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  let json =
    argv.includes('--json') ||
    argv.includes('--format=json') ||
    argv.some((arg, i) => arg === '--format' && argv[i + 1] === 'json');
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        format: { type: 'string' },
        json: { type: 'boolean' },
        case: { type: 'string' },
        evidence: { type: 'string' },
        'as-of': { type: 'string' },
        'settlement-at': { type: 'string' },
        runs: { type: 'string' },
        seed: { type: 'string' },
        property: { type: 'string' },
        path: { type: 'string' },
        strict: { type: 'boolean' },
        'allow-draft': { type: 'boolean' },
        root: { type: 'string' },
        stateful: { type: 'boolean' },
        deep: { type: 'boolean' },
        'old-provenance': { type: 'string' },
        'new-provenance': { type: 'string' },
        'witness-out': { type: 'string' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean' },
      },
    });
    if (
      values.format !== undefined &&
      values.format !== 'text' &&
      values.format !== 'json'
    )
      throw new InputError('--format must be text or json');
    if (values.json && values.format === 'text')
      throw new InputError('--json conflicts with --format text');
    json = Boolean(values.json) || values.format === 'json';
    const [command, file] = positionals;
    if (values.help || values.version) {
      const output = values.version ? ENGINE_VERSION : HELP;
      process.stdout.write(
        json ? `${JSON.stringify({ output })}\n` : `${output}\n`,
      );
      return;
    }
    if (command === 'conformance') {
      if (positionals.length !== 1)
        throw new InputError(
          'conformance does not take positional file arguments',
        );
      const allowed = new Set(['format', 'json', 'case']);
      for (const key of Object.keys(values))
        if (!allowed.has(key))
          throw new InputError(`--${key} is not supported by conformance`);
      const report = await runConformance(
        values.case !== undefined ? { caseId: values.case } : {},
      );
      process.stdout.write(
        json ? `${JSON.stringify(report)}\n` : `${formatConformance(report)}\n`,
      );
      process.exitCode = report.failed === 0 ? 0 : 1;
      return;
    }
    if (values.json)
      throw new InputError(
        `--json is only supported by conformance; use --format json`,
      );
    if (command === 'provenance') {
      const subcommand = positionals[1];
      const claimFile = positionals[2];
      const manifestFile = positionals[3];
      if (
        subcommand !== 'verify' ||
        !claimFile ||
        !manifestFile ||
        positionals.length !== 4
      ) {
        throw new InputError(
          'Expected: claimlint provenance verify <claim-file> <manifest-file> [--strict] [--allow-draft] [--root <dir>] [--format text|json]',
        );
      }
      const allowed = new Set(['format', 'strict', 'allow-draft', 'root']);
      for (const key of Object.keys(values))
        if (!allowed.has(key))
          throw new InputError(
            `--${key} is not supported by provenance verify`,
          );
      if (values.root !== undefined) {
        let rootStat;
        try {
          rootStat = await stat(values.root);
        } catch {
          throw new InputError(
            `--root directory does not exist: ${values.root}`,
          );
        }
        if (!rootStat.isDirectory()) {
          throw new InputError(`--root is not a directory: ${values.root}`);
        }
      }
      const claimInput = await readJson(claimFile);
      const manifestInput = await readJson(manifestFile);
      const strict = Boolean(values.strict);
      const report = validateProvenanceManifest(claimInput, manifestInput, {
        allowDraft: Boolean(values['allow-draft']),
        ...(values.root !== undefined ? { rootDir: values.root } : {}),
      });
      const passed = strict ? report.strictValid : report.valid;
      const jsonOutput = {
        engineVersion: ENGINE_VERSION,
        strict,
        passed,
        ...report,
      };
      process.stdout.write(
        json
          ? `${JSON.stringify(jsonOutput)}\n`
          : `${formatProvenance(report, strict)}\n`,
      );
      process.exitCode = passed ? 0 : 1;
      return;
    }
    if (command === 'impact') {
      if (positionals[1] === 'replay') {
        const witnessFile = positionals[2];
        const oldFile = positionals[3];
        const newFile = positionals[4];
        if (!witnessFile || !oldFile || !newFile || positionals.length !== 5) {
          throw new InputError(
            'Expected: claimlint impact replay <witness-file> <old-claim> <new-claim> [--format text|json]',
          );
        }
        const allowed = new Set(['format']);
        for (const key of Object.keys(values))
          if (!allowed.has(key))
            throw new InputError(`--${key} is not supported by impact replay`);
        const witnessInput = await readJson(witnessFile);
        const oldInput = await readJson(oldFile);
        const newInput = await readJson(newFile);
        const result = replayImpactWitness(witnessInput, oldInput, newInput);
        process.stdout.write(
          json
            ? `${JSON.stringify({ engineVersion: ENGINE_VERSION, ...result })}\n`
            : `${formatImpactReplay(result)}\n`,
        );
        process.exitCode =
          result.status === 'REPLAY_CONFIRMED'
            ? 0
            : result.status === 'REPLAY_MISMATCH'
              ? 1
              : 2;
        return;
      }

      const oldFile = positionals[1];
      const newFile = positionals[2];
      if (!oldFile || !newFile || positionals.length !== 3) {
        throw new InputError(
          'Expected: claimlint impact <old-claim> <new-claim> [--runs <n>] [--seed <n>] [--stateful] [--deep] [--old-provenance <file> --new-provenance <file>] [--witness-out <file>] [--root <dir>] [--format text|json]',
        );
      }
      const allowed = new Set([
        'format',
        'runs',
        'seed',
        'stateful',
        'deep',
        'old-provenance',
        'new-provenance',
        'witness-out',
        'root',
      ]);
      for (const key of Object.keys(values))
        if (!allowed.has(key))
          throw new InputError(`--${key} is not supported by impact`);
      if (
        (values['old-provenance'] !== undefined) !==
        (values['new-provenance'] !== undefined)
      ) {
        throw new InputError(
          '--old-provenance and --new-provenance must be provided together',
        );
      }
      if (values.root !== undefined) {
        let rootStat;
        try {
          rootStat = await stat(values.root);
        } catch {
          throw new InputError(
            `--root directory does not exist: ${values.root}`,
          );
        }
        if (!rootStat.isDirectory()) {
          throw new InputError(`--root is not a directory: ${values.root}`);
        }
      }
      const runs = integer(values.runs, '--runs');
      const seed = integer(values.seed, '--seed');
      const oldInput = await readJson(oldFile);
      const newInput = await readJson(newFile);
      const oldProv =
        values['old-provenance'] !== undefined
          ? await readJson(values['old-provenance'])
          : undefined;
      const newProv =
        values['new-provenance'] !== undefined
          ? await readJson(values['new-provenance'])
          : undefined;
      const report = analyzeImpact(oldInput, newInput, {
        ...(runs !== undefined ? { runs } : {}),
        ...(seed !== undefined ? { seed } : {}),
        ...(values.stateful ? { stateful: true } : {}),
        ...(values.deep ? { deep: true } : {}),
        ...(oldProv !== undefined ? { oldProvenance: oldProv } : {}),
        ...(newProv !== undefined ? { newProvenance: newProv } : {}),
        ...(values.root !== undefined ? { rootDir: values.root } : {}),
      });
      if (values['witness-out'] !== undefined) {
        await assertWritableTargetFile(values['witness-out'], '--witness-out');
        if (report.status === 'DIFFERENCE_FOUND' && report.witness) {
          await atomicWriteTextFile(
            values['witness-out'],
            `${JSON.stringify(report.witness, null, 2)}\n`,
            '--witness-out',
          );
        }
      }
      process.stdout.write(
        json
          ? `${JSON.stringify({ engineVersion: ENGINE_VERSION, ...report })}\n`
          : `${formatImpact(report)}\n`,
      );
      process.exitCode =
        report.status === 'INVALID_COMPARISON' ||
        report.status === 'UNSUPPORTED_COMPARISON'
          ? 2
          : report.status === 'DIFFERENCE_FOUND'
            ? 1
            : 0;
      return;
    }
    if (
      !command ||
      !['validate', 'resolve', 'check'].includes(command) ||
      !file ||
      positionals.length !== 2
    )
      throw new InputError(
        'Expected validate, resolve, check, conformance, provenance verify, or impact; use --help',
      );
    const allowed =
      command === 'resolve'
        ? new Set(['format', 'evidence', 'as-of', 'settlement-at'])
        : command === 'check'
          ? new Set(['format', 'runs', 'seed', 'property', 'path'])
          : new Set(['format']);
    for (const key of Object.keys(values))
      if (!allowed.has(key))
        throw new InputError(`--${key} is not supported by ${command}`);
    const input = await readJson(file);
    if (command === 'validate') {
      const result = validateClaim(input);
      const output = {
        engineVersion: ENGINE_VERSION,
        status: result.valid ? 'VALID_SPEC' : 'INVALID_SPEC',
        valid: result.valid,
        issues: result.issues,
      };
      process.stdout.write(
        json
          ? `${JSON.stringify(output)}\n`
          : `ClaimLint ${ENGINE_VERSION}\nSpecification: ${output.status}\n${result.issues.map((issue) => `  ${issue.code} ${display(issue.path)}: ${display(issue.message)}\n`).join('')}`,
      );
      process.exitCode = result.valid ? 0 : 2;
      return;
    }
    if (command === 'resolve') {
      if (!values.evidence || !values['as-of'])
        throw new InputError('resolve requires --evidence and --as-of');
      const evidence = EvidenceSetSchema.safeParse(
        await readJson(values.evidence),
      );
      if (!evidence.success)
        throw new InputError(
          `Invalid evidence: ${evidence.error.issues
            .slice(0, 8)
            .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
            .join('; ')}`,
        );
      const context = EvaluationContextSchema.safeParse({
        asOf: values['as-of'],
        ...(values['settlement-at']
          ? { settlementAttemptAt: values['settlement-at'] }
          : {}),
      });
      if (!context.success)
        throw new InputError(
          'Invalid evaluation context: timestamps require valid ISO-8601 instants with explicit offsets',
        );
      if (
        context.data.settlementAttemptAt &&
        compareTime(context.data.settlementAttemptAt, context.data.asOf) > 0
      )
        throw new InputError('--settlement-at must not be later than --as-of');
      const result = resolve(input, evidence.data, context.data);
      process.stdout.write(
        json ? `${JSON.stringify(result)}\n` : `${formatResolution(result)}\n`,
      );
      process.exitCode =
        result.status === 'INVALID_SPEC'
          ? 2
          : result.status === 'UNDEFINED'
            ? 1
            : 0;
      return;
    }
    const property = values.property;
    if (
      property !== undefined &&
      !(PROPERTY_IDS as readonly string[]).includes(property)
    )
      throw new InputError(
        `Unknown property; expected one of ${PROPERTY_IDS.join(', ')}`,
      );
    if (values.path !== undefined && property === undefined)
      throw new InputError('--path requires --property');
    const runs = integer(values.runs, '--runs');
    const seed = integer(values.seed, '--seed');
    const report = checkClaim(input, {
      ...(runs !== undefined ? { runs } : {}),
      ...(seed !== undefined ? { seed } : {}),
      ...(property !== undefined ? { property: property as PropertyId } : {}),
      ...(values.path !== undefined ? { path: values.path } : {}),
    });
    process.stdout.write(
      json ? `${JSON.stringify(report)}\n` : `${formatCheck(report)}\n`,
    );
    process.exitCode =
      report.verdict === 'INVALID_SPEC' || report.verdict === 'INCONCLUSIVE'
        ? 2
        : report.verdict === 'COUNTEREXAMPLE_FOUND'
          ? 1
          : 0;
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Unexpected tool failure';
    const output = {
      engineVersion: ENGINE_VERSION,
      status: 'INPUT_OR_TOOL_ERROR',
      error: message,
    };
    if (json) process.stdout.write(`${JSON.stringify(output)}\n`);
    else process.stderr.write(`ClaimLint: ${display(message)}\n`);
    process.exitCode = 2;
  }
}

await main();

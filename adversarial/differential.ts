import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve as resolvePath } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { canonicalJson, lexical } from '../src/canonical.js';
import {
  canonicalResolutionResult,
  digestClaimSpec,
  digestEvaluationContext,
  digestEvidenceSet,
  digestResolutionResult,
  type SemanticResolution,
} from '../src/identity.js';
import {
  ClaimSpecV1Schema,
  EvaluationContextSchema,
  EvidenceSetSchema,
} from '../src/model.js';
import { resolve as resolveTs } from '../src/resolver.js';
import { validateClaim } from '../src/validation.js';
import { runStatefulLifecycleSuite } from './stateful.js';

export const DEFAULT_DIFFERENTIAL_SEED = 20261128;
export const DEFAULT_CI_SNAPSHOT_RUNS = 2000;
export const DEFAULT_DEEP_SNAPSHOT_RUNS = 25000;
export const DEFAULT_CI_STATEFUL_RUNS = 150;
export const DEFAULT_DEEP_STATEFUL_RUNS = 800;

export const DIFFERENTIAL_CATEGORIES = [
  'comparator',
  'decimal',
  'rounding',
  'unit',
  'timing',
  'publication-availability',
  'source-authority',
  'fallback',
  'source-replacement',
  'revision',
  'finality',
  'provisional',
  'missing-data',
  'review',
  'invalid-spec',
] as const;

export type DifferentialCategory = (typeof DIFFERENTIAL_CATEGORIES)[number];

export interface DifferentialBundle {
  id: string;
  seed: number;
  category: DifferentialCategory;
  categories: DifferentialCategory[];
  spec: unknown;
  evidence: unknown;
  context: unknown;
}

export interface EvalSummary {
  validation: {
    claimSchemaValid: boolean;
    claimValid: boolean;
    issueCodes: string[];
    evidenceSchemaValid: boolean;
    contextSchemaValid: boolean;
  };
  semantic: SemanticResolution;
  digests: {
    claimSpec: string | null;
    evidenceSet: string | null;
    evaluationContext: string | null;
    semanticResolution: string;
  };
}

export interface DisagreementArtifact {
  id: string;
  seed: number;
  category: string;
  categories: string[];
  differences: string[];
  spec: unknown;
  evidence: unknown;
  context: unknown;
  minimized?: {
    spec: unknown;
    evidence: unknown;
    context: unknown;
    reductionSteps: number;
  };
  typescript: EvalSummary;
  python: EvalSummary;
  typescriptDigest: string;
  pythonDigest: string;
  commands?: string[];
}

export interface DifferentialReport {
  seed: number;
  snapshotRuns: number;
  statefulRuns: number;
  statefulCheckpoints: number;
  statefulCheckpointTags: Record<string, number>;
  categoryCounts: Record<DifferentialCategory, number>;
  passed: boolean;
  mismatchesCount: number;
  durationMs: number;
  snapshotDurationMs: number;
  statefulDurationMs: number;
  snapshotThroughputPerSec: number;
  disagreements: DisagreementArtifact[];
}

export class DifferentialProtocolError extends Error {}

function repoRoot(): string {
  return fileURLToPath(new URL('..', import.meta.url));
}

export function resolvePythonExecutable(): string {
  const candidates = process.env.CLAIMLINT_PYTHON
    ? [process.env.CLAIMLINT_PYTHON]
    : ['python', 'python3'];
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ['--version'], {
      encoding: 'utf8',
      timeout: 5000,
    });
    if (
      probe.error === undefined &&
      probe.status === 0 &&
      /^Python 3\.\d+/i.test((probe.stdout || probe.stderr).trim())
    ) {
      return candidate;
    }
  }
  throw new DifferentialProtocolError(
    `Unable to locate Python 3 executable (checked: ${candidates.join(', ')})`,
  );
}

/** Persistent JSONL client managing one deterministic Python reference subprocess. */
export class PythonReferenceClient {
  private readonly proc: ChildProcess;
  private readonly lines: AsyncIterableIterator<string>;
  private stderrBuf = '';
  private exitError: Error | undefined;
  private processEnded = false;
  private closed = false;

  constructor(rootDir: string = repoRoot(), pythonBin?: string) {
    const exe = pythonBin ?? resolvePythonExecutable();
    const script = join(
      rootDir,
      'reference',
      'python',
      'claimlint_ref',
      'protocol.py',
    );
    this.proc = spawn(exe, ['-B', '-u', script], {
      cwd: rootDir,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc.stderr?.on('data', (chunk: Buffer) => {
      this.stderrBuf += chunk.toString('utf8');
    });
    this.proc.stdin?.on('error', (err) => {
      if (!this.closed && !this.exitError) {
        this.exitError = new DifferentialProtocolError(
          `Python stdin error: ${err.message}`,
        );
      }
    });
    this.proc.on('error', (err) => {
      this.processEnded = true;
      this.exitError = new DifferentialProtocolError(
        `Python process error: ${err.message}`,
      );
    });
    this.proc.on('close', (code) => {
      this.processEnded = true;
      if (!this.closed && code !== 0 && !this.exitError) {
        this.exitError = new DifferentialProtocolError(
          `Python process exited unexpectedly with code ${code}: ${this.stderrBuf.trim()}`,
        );
      }
    });
    const rl = createInterface({
      input: this.proc.stdout!,
      crlfDelay: Infinity,
    });
    this.lines = rl[Symbol.asyncIterator]();
  }

  async evaluateBatch(
    requests: readonly { spec: unknown; evidence: unknown; context: unknown }[],
  ): Promise<EvalSummary[]> {
    const CHUNK = 128;
    const results: EvalSummary[] = [];
    for (let offset = 0; offset < requests.length; offset += CHUNK) {
      if (this.exitError) throw this.exitError;
      if (this.processEnded) {
        throw new DifferentialProtocolError(
          'Python process ended unexpectedly',
        );
      }
      const slice = requests.slice(offset, offset + CHUNK);
      const payload = slice.map((r) => JSON.stringify(r)).join('\n') + '\n';
      const writable = this.proc.stdin!;
      if (writable.destroyed || writable.writableEnded) {
        throw (
          this.exitError ??
          new DifferentialProtocolError('Python stdin stream is closed')
        );
      }
      if (!writable.write(payload)) {
        await new Promise<void>((resolveWrite) => {
          if (this.exitError || this.processEnded || writable.destroyed) {
            resolveWrite();
            return;
          }
          const finish = () => {
            writable.off('drain', finish);
            writable.off('error', finish);
            writable.off('close', finish);
            this.proc.off('error', finish);
            this.proc.off('close', finish);
            resolveWrite();
          };
          writable.once('drain', finish);
          writable.once('error', finish);
          writable.once('close', finish);
          this.proc.once('error', finish);
          this.proc.once('close', finish);
        });
        if (this.exitError) throw this.exitError;
      }
      for (let i = 0; i < slice.length; i++) {
        const next = await this.lines.next();
        if (this.exitError) throw this.exitError;
        if (next.done) {
          throw new DifferentialProtocolError(
            `Python stdout closed early at item ${offset + i}; stderr: ${this.stderrBuf.trim()}`,
          );
        }
        let parsed: EvalSummary;
        try {
          parsed = JSON.parse(next.value) as EvalSummary;
        } catch {
          throw new DifferentialProtocolError(
            `Invalid JSON response from Python protocol: ${next.value.slice(0, 300)}`,
          );
        }
        if (this.stderrBuf.trim()) {
          throw new DifferentialProtocolError(
            `Unexpected Python stderr output: ${this.stderrBuf.trim()}`,
          );
        }
        results.push(parsed);
      }
    }
    return results;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.proc.stdin?.end();
    await new Promise<void>((resolveClose) => {
      if (
        this.processEnded ||
        this.proc.exitCode !== null ||
        this.proc.signalCode !== null
      ) {
        resolveClose();
        return;
      }
      const timer = setTimeout(() => {
        this.proc.kill();
        resolveClose();
      }, 3000);
      this.proc.once('close', () => {
        clearTimeout(timer);
        resolveClose();
      });
    });
  }
}

export function evaluateTypeScript(
  spec: unknown,
  evidence: unknown,
  context: unknown,
): EvalSummary {
  const claimSchema = ClaimSpecV1Schema.safeParse(spec);
  const claimValidation = validateClaim(spec);
  const evSchema = EvidenceSetSchema.safeParse(evidence);
  const ctxSchema = EvaluationContextSchema.safeParse(context);
  const resolved = resolveTs(spec, evidence, context);
  return {
    validation: {
      claimSchemaValid: claimSchema.success,
      claimValid: claimValidation.valid,
      issueCodes: claimValidation.valid
        ? []
        : [...new Set(claimValidation.issues.map((i) => i.code))].sort(lexical),
      evidenceSchemaValid: evSchema.success,
      contextSchemaValid: ctxSchema.success,
    },
    semantic: canonicalResolutionResult(resolved),
    digests: {
      claimSpec: claimValidation.valid ? digestClaimSpec(spec) : null,
      evidenceSet: evSchema.success ? digestEvidenceSet(evidence) : null,
      evaluationContext: ctxSchema.success
        ? digestEvaluationContext(context)
        : null,
      semanticResolution: digestResolutionResult(resolved),
    },
  };
}

export function compareEvaluations(ts: EvalSummary, py: EvalSummary): string[] {
  const diffs: string[] = [];
  if (ts.validation.claimSchemaValid !== py.validation.claimSchemaValid) {
    diffs.push(
      `claimSchemaValid: TS=${ts.validation.claimSchemaValid} vs PY=${py.validation.claimSchemaValid}`,
    );
  }
  if (ts.validation.claimValid !== py.validation.claimValid) {
    diffs.push(
      `claimValid: TS=${ts.validation.claimValid} vs PY=${py.validation.claimValid}`,
    );
  }
  if (
    canonicalJson(ts.validation.issueCodes) !==
    canonicalJson(py.validation.issueCodes)
  ) {
    diffs.push(
      `issueCodes: TS=${canonicalJson(ts.validation.issueCodes)} vs PY=${canonicalJson(py.validation.issueCodes)}`,
    );
  }
  if (ts.validation.evidenceSchemaValid !== py.validation.evidenceSchemaValid) {
    diffs.push(
      `evidenceSchemaValid: TS=${ts.validation.evidenceSchemaValid} vs PY=${py.validation.evidenceSchemaValid}`,
    );
  }
  if (ts.validation.contextSchemaValid !== py.validation.contextSchemaValid) {
    diffs.push(
      `contextSchemaValid: TS=${ts.validation.contextSchemaValid} vs PY=${py.validation.contextSchemaValid}`,
    );
  }
  if (ts.digests.claimSpec !== py.digests.claimSpec) {
    diffs.push(
      `digests.claimSpec: TS=${ts.digests.claimSpec} vs PY=${py.digests.claimSpec}`,
    );
  }
  if (ts.digests.evidenceSet !== py.digests.evidenceSet) {
    diffs.push(
      `digests.evidenceSet: TS=${ts.digests.evidenceSet} vs PY=${py.digests.evidenceSet}`,
    );
  }
  if (ts.digests.evaluationContext !== py.digests.evaluationContext) {
    diffs.push(
      `digests.evaluationContext: TS=${ts.digests.evaluationContext} vs PY=${py.digests.evaluationContext}`,
    );
  }
  if (canonicalJson(ts.semantic) !== canonicalJson(py.semantic)) {
    diffs.push(
      `semantic: TS=${canonicalJson(ts.semantic)} vs PY=${canonicalJson(py.semantic)}`,
    );
  }
  if (ts.digests.semanticResolution !== py.digests.semanticResolution) {
    diffs.push(
      `digests.semanticResolution: TS=${ts.digests.semanticResolution} vs PY=${py.digests.semanticResolution}`,
    );
  }
  return diffs;
}

class SeededRng {
  private state: number;
  constructor(seed: number) {
    this.state = seed >>> 0 || 1;
  }
  next(): number {
    let x = (this.state += 0x6d2b79f5);
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  }
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }
  bool(prob = 0.5): boolean {
    return this.next() < prob;
  }
  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length)]!;
  }
}

const TIMING_GRID = [
  '2027-01-01T00:00:00Z', // 0: start
  '2027-02-15T00:00:00Z', // 1: inside
  '2027-04-01T00:00:00Z', // 2: end
  '2027-04-30T23:59:59.999999999Z', // 3: deadline - 1ns
  '2027-05-01T00:00:00Z', // 4: publicationDeadline
  '2027-05-01T00:00:00.000000001Z', // 5: deadline + 1ns
  '2027-05-01T00:00:01Z', // 6: deadline + 1s
  '2027-05-10T00:00:00Z', // 7: determinationAt
  '2027-05-10T00:00:00.000000001Z', // 8: det + 1ns
  '2027-05-12T00:00:00Z', // 9: between det & settle
  '2027-05-15T00:00:00Z', // 10: settlementAt
  '2027-05-15T00:00:01Z', // 11: settle + 1s
  '2027-06-01T00:00:00Z', // 12: future
] as const;

function withOffset(utc: string, rng: SeededRng): string {
  const mode = rng.int(0, 3);
  if (mode === 0 || !utc.endsWith('Z')) return utc;
  if (mode === 1) {
    // Only convert whole seconds cleanly for non-subsecond strings to test exact offset normalization
    if (utc === '2027-05-01T00:00:00Z') return '2027-05-01T05:30:00+05:30';
    if (utc === '2027-05-15T00:00:00Z') return '2027-05-14T19:00:00-05:00';
    if (utc === '2027-05-10T00:00:00Z') return '2027-05-10T02:00:00+02:00';
  }
  return utc;
}

const COMPARATOR_ORDER = ['>', '>=', '<', '<=', '==', '!='] as const;

const EXACT_TIE_STRIKES = [
  '0',
  '31',
  '31.05',
  '-2',
  '9007199254740993',
] as const;

const HALF_TIE_BOUNDARY_CASES = [
  {
    unit: 'USD' as const,
    decimalPlaces: 0,
    mode: 'halfEven' as const,
    raw: '32.5',
    strike: '32',
    comparator: '==' as const,
  },
  {
    unit: 'USD' as const,
    decimalPlaces: 0,
    mode: 'halfEven' as const,
    raw: '-2.5',
    strike: '-2',
    comparator: '==' as const,
  },
  {
    unit: 'USD_billion' as const,
    decimalPlaces: 1,
    mode: 'halfEven' as const,
    raw: '31.05',
    strike: '31',
    comparator: '>' as const,
  },
  {
    unit: 'USD' as const,
    decimalPlaces: 1,
    mode: 'halfEven' as const,
    raw: '-0.05',
    strike: '0',
    comparator: '<' as const,
  },
  {
    unit: 'USD_million' as const,
    decimalPlaces: 2,
    mode: 'halfEven' as const,
    raw: '10.005',
    strike: '10',
    comparator: '==' as const,
  },
  {
    unit: 'USD' as const,
    decimalPlaces: 1,
    mode: 'halfUp' as const,
    raw: '31.05',
    strike: '31.1',
    comparator: '==' as const,
  },
  {
    unit: 'USD' as const,
    decimalPlaces: 1,
    mode: 'truncate' as const,
    raw: '31.09',
    strike: '31',
    comparator: '==' as const,
  },
  {
    unit: 'USD' as const,
    decimalPlaces: 1,
    mode: 'halfEven' as const,
    raw: '31.25',
    strike: '31.25',
    comparator: '==' as const,
  },
] as const;

const USD_SCALE_CROSSING_CASES = [
  {
    refUnit: 'USD' as const,
    obsUnit: 'USD_million' as const,
    raw: '0.05',
    strike: '1000',
    comparator: '>' as const,
  },
  {
    refUnit: 'USD_million' as const,
    obsUnit: 'USD' as const,
    raw: '50000',
    strike: '1',
    comparator: '<' as const,
  },
  {
    refUnit: 'USD_billion' as const,
    obsUnit: 'USD_million' as const,
    raw: '50',
    strike: '0.001',
    comparator: '>' as const,
  },
  {
    refUnit: 'USD_million' as const,
    obsUnit: 'USD_billion' as const,
    raw: '0.002',
    strike: '10',
    comparator: '>' as const,
  },
  {
    refUnit: 'USD' as const,
    obsUnit: 'USD_billion' as const,
    raw: '0.00005',
    strike: '1000',
    comparator: '>' as const,
  },
] as const;

export function generateDifferentialSnapshots(
  seed: number,
  count: number,
): DifferentialBundle[] {
  const rng = new SeededRng(seed);
  const bundles: DifferentialBundle[] = [];

  for (let idx = 0; idx < count; idx++) {
    const categories = new Set<DifferentialCategory>();
    const modePick = idx % 16;
    const modeTier = Math.floor(idx / 16);
    const cleanBoundaryMode =
      modePick === 0 || modePick === 2 || modePick === 3;

    const halfTieCase =
      modePick === 2
        ? HALF_TIE_BOUNDARY_CASES[modeTier % HALF_TIE_BOUNDARY_CASES.length]!
        : undefined;
    const unitCrossingCase =
      modePick === 3
        ? USD_SCALE_CROSSING_CASES[modeTier % USD_SCALE_CROSSING_CASES.length]!
        : undefined;

    const unit = halfTieCase
      ? halfTieCase.unit
      : unitCrossingCase
        ? unitCrossingCase.refUnit
        : rng.pick([
            'USD_billion',
            'USD_million',
            'USD',
            'percent',
            'count',
          ] as const);
    categories.add('unit');

    const comparator =
      modePick === 0
        ? COMPARATOR_ORDER[modeTier % COMPARATOR_ORDER.length]!
        : halfTieCase
          ? halfTieCase.comparator
          : unitCrossingCase
            ? unitCrossingCase.comparator
            : rng.pick(COMPARATOR_ORDER);
    categories.add('comparator');

    const largeDecimalMode =
      !cleanBoundaryMode && (modePick === 1 || rng.bool(0.15));
    const strike =
      modePick === 0
        ? EXACT_TIE_STRIKES[
            Math.floor(modeTier / 6) % EXACT_TIE_STRIKES.length
          ]!
        : halfTieCase
          ? halfTieCase.strike
          : unitCrossingCase
            ? unitCrossingCase.strike
            : largeDecimalMode
              ? rng.pick([
                  '9007199254740993',
                  '90071992547409931234567890.000000001',
                  '0',
                  '-0.01',
                  '31.05',
                  '0.001',
                ])
              : rng.pick([
                  '31',
                  '31.1',
                  '31.5',
                  '32',
                  '50',
                  '100',
                  '1000',
                  '0',
                  '0.001',
                ]);
    categories.add('decimal');

    const useRounding =
      modePick === 2 || (!cleanBoundaryMode && rng.bool(0.45));
    const rounding = halfTieCase
      ? { decimalPlaces: halfTieCase.decimalPlaces, mode: halfTieCase.mode }
      : useRounding
        ? {
            decimalPlaces: rng.pick([0, 1, 2]),
            mode: rng.pick(['halfEven', 'halfUp', 'truncate'] as const),
          }
        : undefined;
    if (rounding) categories.add('rounding');

    const isUsd =
      unit === 'USD' || unit === 'USD_million' || unit === 'USD_billion';
    const policies: Record<string, unknown> = {};
    if (cleanBoundaryMode) {
      policies.missingData = 'review';
      policies.latePublication = 'acceptUntilDetermination';
      policies.sourceConflict = 'precedence';
      policies.corrections = 'freezeAtDetermination';
      policies.sourceReplacement = 'fallback';
      policies.provisional = 'finalOnly';
      policies.dispute = {
        processId: 'diff-dispute-v1',
        description: 'Differential testing dispute process.',
      };
      if (modePick === 3) {
        if (modeTier % 5 !== 4) {
          policies.units = 'convertUSD';
        }
      } else {
        policies.units = 'exact';
      }
      if (rounding) policies.rounding = rounding;
      categories.add('finality');
      categories.add('review');
    } else {
      if (rng.bool(0.75))
        policies.missingData = rng.pick(['yes', 'no', 'review']);
      else categories.add('missing-data');

      if (rng.bool(0.8))
        policies.latePublication = rng.pick([
          'reject',
          'acceptUntilDetermination',
          'review',
        ]);
      else categories.add('publication-availability');

      if (modePick === 6) {
        // Target missing sourceConflict with disagreement
        categories.add('source-authority');
      } else if (rng.bool(0.8)) {
        policies.sourceConflict = rng.pick(['precedence', 'review']);
      }

      if (modePick === 9) {
        policies.corrections = 'latestUntilSettlement';
        categories.add('finality');
      } else if (rng.bool(0.82)) {
        policies.corrections = rng.pick([
          'freezeAtDetermination',
          'latestUntilSettlement',
          'review',
        ]);
        categories.add('finality');
      }

      if (modePick === 8 || rng.bool(0.75)) {
        policies.sourceReplacement = rng.pick(['fallback', 'review']);
        categories.add('source-replacement');
      }

      if (rng.bool(0.8)) {
        policies.provisional = rng.pick(['finalOnly', 'accept', 'review']);
        categories.add('provisional');
      }

      if (rng.bool(0.75)) {
        policies.units = isUsd ? rng.pick(['exact', 'convertUSD']) : 'exact';
      }

      for (const evPolicy of [
        'metricDiscontinuation',
        'definitionDrift',
        'calendarChange',
        'corporateAction',
      ]) {
        if (rng.bool(0.72))
          policies[evPolicy] = rng.pick(['yes', 'no', 'review']);
      }

      if (rounding) policies.rounding = rounding;

      const usesReview = Object.values(policies).includes('review');
      if (usesReview || rng.bool(0.85)) {
        policies.dispute = {
          processId: 'diff-dispute-v1',
          description: 'Differential testing dispute process.',
        };
        categories.add('review');
      }
    }

    const compressedTiming = !cleanBoundaryMode && rng.bool(0.2);
    const startTs = TIMING_GRID[0];
    const endTs = TIMING_GRID[2];
    const pubTs = compressedTiming ? TIMING_GRID[2] : TIMING_GRID[4];
    const detTs = compressedTiming ? TIMING_GRID[4] : TIMING_GRID[7];
    const settleTs = compressedTiming ? TIMING_GRID[4] : TIMING_GRID[10];

    const sources: Record<string, unknown>[] = [
      { id: 'primary', name: 'Primary', priority: 1 },
      { id: 'secondary', name: 'Secondary', priority: 2 },
      { id: 'backup', name: 'Backup', priority: 3, replaces: 'primary' },
    ];
    if (rng.bool(0.3)) {
      sources.push({
        id: 'backup-2',
        name: 'Chained Backup',
        priority: 4,
        replaces: 'backup',
      });
      categories.add('fallback');
    }

    const spec: Record<string, unknown> = {
      schemaVersion: '1.0',
      id: `diff-claim-${idx}`,
      title: `Differential Claim ${idx}`,
      reference: {
        entityId: 'acme',
        entityName: 'Acme Corp',
        metricId: 'rev',
        metricName: 'Revenue',
        metricDefinition: 'Reported metric value',
        definitionId: 'def-v1',
        unit,
        reportingPeriod: {
          id: '2027-Q1',
          start: startTs,
          end: endTs,
          calendar: 'acme-cal',
        },
      },
      condition: { comparator, strike },
      sources,
      timing: {
        observationStart: withOffset(startTs, rng),
        observationEnd: withOffset(endTs, rng),
        publicationDeadline: withOffset(pubTs, rng),
        determinationAt: withOffset(detTs, rng),
        settlementAt: withOffset(settleTs, rng),
      },
      policies,
      payout: rng.bool(0.85)
        ? { currency: 'USD', yes: '1', no: '0' }
        : { currency: 'USD', yes: '0.75', no: '0.25' },
    };

    // Build observations and events across edge shapes BEFORE invalidation mutator
    const observations: Record<string, unknown>[] = [];
    const events: Record<string, unknown>[] = [];

    if (cleanBoundaryMode) {
      let cleanValue = strike;
      let cleanUnit: string = unit;
      if (halfTieCase) {
        cleanValue = halfTieCase.raw;
        cleanUnit = halfTieCase.unit;
      } else if (unitCrossingCase) {
        cleanValue = unitCrossingCase.raw;
        cleanUnit = unitCrossingCase.obsUnit;
      } else {
        // Mode 0: hit exact equality and +/-1 ULP (including float64 collision) around strike
        const offsetMod = Math.floor(modeTier / 6) % 3;
        if (offsetMod === 1) {
          cleanValue = strike === '0' ? '-0.000000001' : '0';
        } else if (offsetMod === 2) {
          cleanValue = '9007199254740992';
        }
      }
      observations.push({
        id: 'obs-clean-0',
        sourceId: 'primary',
        entityId: 'acme',
        metricId: 'rev',
        definitionId: 'def-v1',
        value: cleanValue,
        unit: cleanUnit,
        reportingPeriod: {
          id: '2027-Q1',
          start: startTs,
          end: endTs,
          calendar: 'acme-cal',
        },
        publishedAt: withOffset(TIMING_GRID[2]!, rng),
        availableAt: withOffset(TIMING_GRID[2]!, rng),
        status: 'final',
      });
    } else {
      const makeObs = (
        oid: string,
        overrides: Record<string, unknown> = {},
      ) => {
        const obsVal = largeDecimalMode
          ? rng.pick([
              strike,
              '9007199254740994',
              '9007199254740992',
              '90071992547409931234567890.000000002',
              '31.04',
              '31.05',
              '0.05',
            ])
          : rng.pick([
              strike,
              '0.05',
              '30',
              '31',
              '31.04',
              '31.05',
              '32',
              '32.5',
              '99',
              '101',
              '31000',
              '32000',
            ]);
        const pubSlot = rng.pick([0, 2, 3, 4, 5, 7, 8, 9, 10, 11]);
        const availSlot = Math.max(
          pubSlot,
          rng.pick([2, 4, 7, 8, 9, 10, 11, 12]),
        );
        const obsUnit =
          isUsd && rng.bool(0.35)
            ? rng.pick(['USD', 'USD_million', 'USD_billion'])
            : rng.bool(0.1)
              ? rng.pick(['percent', 'count'])
              : unit;
        return {
          id: oid,
          sourceId: rng.pick(sources.map((s) => String(s.id))),
          entityId: rng.bool(0.95) ? 'acme' : 'other-entity',
          metricId: rng.bool(0.95) ? 'rev' : 'other-metric',
          definitionId: rng.bool(0.92) ? 'def-v1' : 'def-v2',
          value: obsVal,
          unit: obsUnit,
          reportingPeriod: {
            id: rng.bool(0.92) ? '2027-Q1' : 'wrong-period',
            start: startTs,
            end: endTs,
            calendar: 'acme-cal',
          },
          publishedAt: withOffset(TIMING_GRID[pubSlot]!, rng),
          availableAt: withOffset(TIMING_GRID[availSlot]!, rng),
          status: rng.bool(0.75) ? 'final' : 'provisional',
          ...overrides,
        };
      };

      const obsCount = modePick === 12 ? 0 : rng.int(1, 5);
      for (let o = 0; o < obsCount; o++) {
        observations.push(makeObs(`obs-${o}`));
      }

      // Ensure modePick === 6 also exercises conflicting primary vs secondary values when sourceConflict is omitted.
      if (modePick === 6) {
        observations.push(
          makeObs('obs-conf-p', {
            sourceId: 'primary',
            entityId: 'acme',
            metricId: 'rev',
            definitionId: 'def-v1',
            unit,
            value: '30',
            status: 'final',
            publishedAt: TIMING_GRID[3],
            availableAt: TIMING_GRID[3],
            reportingPeriod: {
              id: '2027-Q1',
              start: startTs,
              end: endTs,
              calendar: 'acme-cal',
            },
          }),
          makeObs('obs-conf-s', {
            sourceId: 'secondary',
            entityId: 'acme',
            metricId: 'rev',
            definitionId: 'def-v1',
            unit,
            value: '100',
            status: 'final',
            publishedAt: TIMING_GRID[3],
            availableAt: TIMING_GRID[3],
            reportingPeriod: {
              id: '2027-Q1',
              start: startTs,
              end: endTs,
              calendar: 'acme-cal',
            },
          }),
        );
      }

      // Revision injection (valid chains, multi-hop chains, aliases, and malformed edges)
      if (
        observations.length >= 1 &&
        (modePick === 9 || modePick === 10 || rng.bool(0.45))
      ) {
        categories.add('revision');
        if (modePick === 10 && modeTier % 4 < 2) {
          policies.corrections = 'freezeAtDetermination';
          policies.sourceConflict = 'precedence';
          policies.units = 'exact';
          observations.length = 0;
          if (modeTier % 4 === 0) {
            observations.push(
              makeObs('obs-rev-parent', {
                sourceId: 'primary',
                entityId: 'acme',
                metricId: 'rev',
                definitionId: 'def-v1',
                unit,
                value: '32',
                publishedAt: TIMING_GRID[4],
                availableAt: TIMING_GRID[4],
                status: 'final',
                reportingPeriod: {
                  id: '2027-Q1',
                  start: startTs,
                  end: endTs,
                  calendar: 'acme-cal',
                },
              }),
              makeObs('obs-rev-back', {
                sourceId: 'primary',
                entityId: 'acme',
                metricId: 'rev',
                definitionId: 'def-v1',
                unit,
                revises: 'obs-rev-parent',
                value: '30',
                publishedAt: TIMING_GRID[2],
                availableAt: TIMING_GRID[4],
                status: 'final',
                reportingPeriod: {
                  id: '2027-Q1',
                  start: startTs,
                  end: endTs,
                  calendar: 'acme-cal',
                },
              }),
            );
          } else {
            observations.push(
              makeObs('obs-a1', {
                sourceId: 'primary',
                entityId: 'acme',
                metricId: 'rev',
                definitionId: 'def-v1',
                unit,
                value: '32',
                publishedAt: TIMING_GRID[2],
                availableAt: TIMING_GRID[2],
                status: 'final',
                reportingPeriod: {
                  id: '2027-Q1',
                  start: startTs,
                  end: endTs,
                  calendar: 'acme-cal',
                },
              }),
              makeObs('obs-a2', {
                sourceId: 'primary',
                entityId: 'acme',
                metricId: 'rev',
                definitionId: 'def-v1',
                unit,
                value: '32',
                publishedAt: TIMING_GRID[2],
                availableAt: TIMING_GRID[2],
                status: 'final',
                reportingPeriod: {
                  id: '2027-Q1',
                  start: startTs,
                  end: endTs,
                  calendar: 'acme-cal',
                },
              }),
              makeObs('obs-rev-alias', {
                sourceId: 'primary',
                entityId: 'acme',
                metricId: 'rev',
                definitionId: 'def-v1',
                unit,
                revises: 'obs-a1',
                value: '30',
                publishedAt: TIMING_GRID[4],
                availableAt: TIMING_GRID[4],
                status: 'final',
                reportingPeriod: {
                  id: '2027-Q1',
                  start: startTs,
                  end: endTs,
                  calendar: 'acme-cal',
                },
              }),
            );
          }
        } else {
          const parent = observations[0]!;
          const revPub = TIMING_GRID[rng.pick([4, 7, 9, 10])]!;
          const revAvail = TIMING_GRID[rng.pick([7, 9, 10, 11])]!;
          const gridStrings: readonly string[] = TIMING_GRID;
          const pPubIdx = gridStrings.indexOf(String(parent.publishedAt));
          const pAvailIdx = gridStrings.indexOf(String(parent.availableAt));
          const badRev = modePick === 10 && rng.bool(0.5);
          if (badRev) {
            const backwardChildSlot = pPubIdx > 2 ? 2 : 0;
            if (backwardChildSlot === 0 && pPubIdx <= 2) {
              parent.publishedAt = TIMING_GRID[4];
              if (gridStrings.indexOf(String(parent.availableAt)) < 4) {
                parent.availableAt = TIMING_GRID[4];
              }
            }
            observations.push(
              makeObs('obs-rev-bad', {
                sourceId: parent.sourceId,
                revises: rng.pick(['missing-parent', String(parent.id)]),
                publishedAt:
                  TIMING_GRID[backwardChildSlot === 0 ? 2 : backwardChildSlot],
                availableAt:
                  TIMING_GRID[Math.max(pAvailIdx >= 0 ? pAvailIdx : 2, 2)],
              }),
            );
          } else {
            const effPub =
              pPubIdx >= 0 && TIMING_GRID.indexOf(revPub) < pPubIdx
                ? String(parent.publishedAt)
                : revPub;
            const effAvail =
              pAvailIdx >= 0 && TIMING_GRID.indexOf(revAvail) < pAvailIdx
                ? String(parent.availableAt)
                : revAvail;
            const finalAvail = effAvail < effPub ? effPub : effAvail;
            observations.push(
              makeObs('obs-rev-1', {
                sourceId: parent.sourceId,
                revises: String(parent.id),
                publishedAt: effPub,
                availableAt: finalAvail,
                status: rng.bool(0.8) ? 'final' : 'provisional',
              }),
            );
          }
        }
      }

      const cleanRevMode = modePick === 10 && modeTier % 4 < 2;

      // Alias / duplicate / same-ID injection
      if (!cleanRevMode && observations.length >= 1 && rng.bool(0.3)) {
        const target = observations[0]!;
        if (rng.bool(0.7)) {
          observations.push({
            ...structuredClone(target),
            id: rng.bool(0.5) ? String(target.id) : '00-alias-copy',
          });
        } else {
          // Conflicting payload under same ID or avail < pub
          observations.push({
            ...structuredClone(target),
            id: rng.bool(0.5) ? String(target.id) : 'obs-backdated',
            value: target.value === '32' ? '33' : '32',
            ...(rng.bool(0.5)
              ? {
                  publishedAt: TIMING_GRID[7],
                  availableAt: TIMING_GRID[2],
                }
              : {}),
          });
        }
      }

      // World events (outages, replacement, structural)
      if (
        !cleanRevMode &&
        (modePick === 7 || modePick === 8 || rng.bool(0.5))
      ) {
        const evtCount = rng.int(1, 3);
        for (let e = 0; e < evtCount; e++) {
          const eType = rng.pick([
            'sourceOutage',
            'sourceReplacement',
            'metricDiscontinuation',
            'definitionDrift',
            'calendarChange',
            'corporateAction',
          ] as const);
          const occSlot = rng.pick([1, 2, 4, 7, 9, 10]);
          const availSlot = Math.max(occSlot, rng.pick([2, 4, 7, 9, 10, 11]));
          events.push({
            id: `evt-${e}`,
            sourceId: rng.pick(sources.map((s) => String(s.id))),
            entityId: 'acme',
            ...(rng.bool(0.8) ? { metricId: 'rev' } : {}),
            type: eType,
            occurredAt: TIMING_GRID[occSlot],
            availableAt: TIMING_GRID[availSlot],
          });
          if (eType === 'sourceOutage' || eType === 'sourceReplacement') {
            categories.add('source-replacement');
          }
        }
      }
    }

    const evidence: Record<string, unknown> = {
      observations,
      ...(cleanBoundaryMode || rng.bool(0.9) ? { events } : {}),
    };

    // Context (before settlement, at settlement, after determination, historical settlementAttemptAt, invalid)
    categories.add('timing');
    const keepSettled =
      cleanBoundaryMode || (modePick === 10 && modeTier % 4 < 2);
    const asOfSlot = keepSettled ? 10 : rng.pick([0, 4, 7, 9, 10, 11, 12]);
    const context: Record<string, unknown> = {
      asOf: withOffset(TIMING_GRID[asOfSlot]!, rng),
    };
    if (!keepSettled && rng.bool(0.35)) {
      const attemptSlot = rng.pick([0, 4, 7, 9, 10, 11]);
      context.settlementAttemptAt = withOffset(TIMING_GRID[attemptSlot]!, rng);
    }

    // Intentional un-prefiltered invalid-spec / invalid-evidence / invalid-context cases (~8%)
    if (!cleanBoundaryMode && (modePick === 15 || rng.bool(0.06))) {
      categories.add('invalid-spec');
      const mutationKind = rng.int(0, 10);
      if (mutationKind === 0) {
        (spec.sources as Record<string, unknown>[])[0]!.replaces = 'backup';
      } else if (mutationKind === 1) {
        (spec.sources as Record<string, unknown>[])[1]!.priority = 1;
      } else if (mutationKind === 2) {
        (spec.condition as Record<string, unknown>).strike = '31.0';
      } else if (mutationKind === 3) {
        (spec.payout as Record<string, unknown>).yes = '0';
      } else if (mutationKind === 4) {
        delete policies.dispute;
        policies.missingData = 'review';
      } else if (mutationKind === 5) {
        (spec.reference as Record<string, unknown>).unit = 'count';
        policies.units = 'convertUSD';
      } else if (mutationKind === 6) {
        (spec.timing as Record<string, unknown>).determinationAt =
          '2027-05-20T00:00:00Z';
      } else if (mutationKind === 7) {
        context.asOf = '2016-12-31T23:59:60Z'; // leap second!
      } else if (mutationKind === 8 && observations[0]) {
        observations[0].publishedAt = '2027-02-29T00:00:00Z'; // invalid calendar!
      } else if (mutationKind === 9) {
        (spec.sources as Record<string, unknown>[])[2]!.replaces = 'missing';
      } else {
        context.asOf = '2027-05-01T00:00:00Z';
        context.settlementAttemptAt = '2027-05-15T00:00:00Z';
      }
    }

    const catList = [...categories].sort(lexical);
    bundles.push({
      id: `snap-${seed}-${idx}`,
      seed,
      category: catList[0] ?? 'comparator',
      categories: catList,
      spec,
      evidence,
      context,
    });
  }

  return bundles;
}

function asObj(val: unknown): Record<string, unknown> | undefined {
  return val !== null && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : undefined;
}

/** Delta-debugging shrinker reducing failing inputs while preserving disagreement. */
export async function shrinkDisagreement(
  specInput: unknown,
  evidenceInput: unknown,
  contextInput: unknown,
  evalPair: (
    spec: unknown,
    evidence: unknown,
    context: unknown,
  ) => Promise<{ diffs: string[]; ts: EvalSummary; py: EvalSummary }>,
): Promise<{
  spec: unknown;
  evidence: unknown;
  context: unknown;
  ts: EvalSummary;
  py: EvalSummary;
  diffs: string[];
  reductionSteps: number;
}> {
  let bestSpec = structuredClone(specInput);
  let bestEv = structuredClone(evidenceInput);
  let bestCtx = structuredClone(contextInput);
  let bestRes = await evalPair(bestSpec, bestEv, bestCtx);
  let steps = 0;

  const tryCandidate = async (
    cSpec: unknown,
    cEv: unknown,
    cCtx: unknown,
  ): Promise<boolean> => {
    const res = await evalPair(cSpec, cEv, cCtx);
    if (res.diffs.length > 0) {
      bestSpec = cSpec;
      bestEv = cEv;
      bestCtx = cCtx;
      bestRes = res;
      steps++;
      return true;
    }
    return false;
  };

  // 1. Shrink observations
  const evObj = asObj(bestEv);
  if (evObj && Array.isArray(evObj.observations)) {
    let i = evObj.observations.length - 1;
    while (i >= 0) {
      const candidateEv = structuredClone(bestEv) as Record<string, unknown>;
      const obsList = candidateEv.observations as unknown[];
      obsList.splice(i, 1);
      if (!(await tryCandidate(bestSpec, candidateEv, bestCtx))) {
        i--;
      } else {
        i = Math.min(i, obsList.length - 1);
      }
    }
  }

  // 2. Shrink events
  const evObj2 = asObj(bestEv);
  if (evObj2 && Array.isArray(evObj2.events)) {
    let i = evObj2.events.length - 1;
    while (i >= 0) {
      const candidateEv = structuredClone(bestEv) as Record<string, unknown>;
      const evtList = candidateEv.events as unknown[];
      evtList.splice(i, 1);
      if (!(await tryCandidate(bestSpec, candidateEv, bestCtx))) {
        i--;
      } else {
        i = Math.min(i, evtList.length - 1);
      }
    }
  }

  // 3. Shrink sources (keep at least 1)
  const specObj = asObj(bestSpec);
  if (specObj && Array.isArray(specObj.sources) && specObj.sources.length > 1) {
    let i = specObj.sources.length - 1;
    while (i >= 0 && (asObj(bestSpec)?.sources as unknown[]).length > 1) {
      const candidateSpec = structuredClone(bestSpec) as Record<
        string,
        unknown
      >;
      const srcList = candidateSpec.sources as unknown[];
      srcList.splice(i, 1);
      if (!(await tryCandidate(candidateSpec, bestEv, bestCtx))) {
        i--;
      } else {
        i = Math.min(i, srcList.length - 1);
      }
    }
  }

  // 4. Shrink optional policies
  const policiesObj = asObj(asObj(bestSpec)?.policies);
  if (policiesObj) {
    for (const key of Object.keys(policiesObj)) {
      const candidateSpec = structuredClone(bestSpec) as Record<
        string,
        unknown
      >;
      delete (candidateSpec.policies as Record<string, unknown>)[key];
      await tryCandidate(candidateSpec, bestEv, bestCtx);
    }
  }

  // 5. Simplify overly long decimal literals to minimal distinguishing form
  const specStrike = asObj(asObj(bestSpec)?.condition)?.strike;
  if (typeof specStrike === 'string' && specStrike.length > 4) {
    const candidateSpec = structuredClone(bestSpec) as Record<string, unknown>;
    (candidateSpec.condition as Record<string, unknown>).strike = '31';
    await tryCandidate(candidateSpec, bestEv, bestCtx);
  }

  return {
    spec: bestSpec,
    evidence: bestEv,
    context: bestCtx,
    ts: bestRes.ts,
    py: bestRes.py,
    diffs: bestRes.diffs,
    reductionSteps: steps,
  };
}

export interface DifferentialRunOptions {
  seed?: number;
  snapshotRuns?: number;
  statefulRuns?: number;
  maxStatefulCheckpoints?: number;
  deep?: boolean;
  artifactDir?: string;
  maxDisagreements?: number;
  pythonBin?: string;
  tsEvaluator?: (
    spec: unknown,
    evidence: unknown,
    context: unknown,
  ) => EvalSummary;
}

export async function runDifferentialSuite(
  options: DifferentialRunOptions = {},
): Promise<DifferentialReport> {
  const started = Date.now();
  const deep = options.deep ?? false;
  const seed = options.seed ?? DEFAULT_DIFFERENTIAL_SEED;
  const snapshotRuns =
    options.snapshotRuns ??
    (deep ? DEFAULT_DEEP_SNAPSHOT_RUNS : DEFAULT_CI_SNAPSHOT_RUNS);
  const statefulRuns =
    options.statefulRuns ??
    (deep ? DEFAULT_DEEP_STATEFUL_RUNS : DEFAULT_CI_STATEFUL_RUNS);
  const maxCheckpoints =
    options.maxStatefulCheckpoints ?? (deep ? 15000 : 2500);
  const maxDisagreements = options.maxDisagreements ?? 20;
  const evalTs = options.tsEvaluator ?? evaluateTypeScript;

  const categoryCounts = Object.fromEntries(
    DIFFERENTIAL_CATEGORIES.map((c) => [c, 0]),
  ) as Record<DifferentialCategory, number>;

  const tagCounts: Record<string, number> = {};
  const disagreements: DisagreementArtifact[] = [];

  const client = new PythonReferenceClient(repoRoot(), options.pythonBin);

  try {
    const evalPair = async (s: unknown, e: unknown, c: unknown) => {
      const ts = evalTs(s, e, c);
      const [py] = await client.evaluateBatch([
        { spec: s, evidence: e, context: c },
      ]);
      const diffs = compareEvaluations(ts, py!);
      return { diffs, ts, py: py! };
    };

    // Phase A: Generated snapshots
    const snapStart = Date.now();
    const bundles = generateDifferentialSnapshots(seed, snapshotRuns);
    for (const bundle of bundles) {
      for (const cat of bundle.categories) {
        categoryCounts[cat] = (categoryCounts[cat] ?? 0) + 1;
      }
    }

    const tsResults = bundles.map((b) => evalTs(b.spec, b.evidence, b.context));
    const pyResults = await client.evaluateBatch(
      bundles.map((b) => ({
        spec: b.spec,
        evidence: b.evidence,
        context: b.context,
      })),
    );
    const snapshotDurationMs = Date.now() - snapStart;

    for (let i = 0; i < bundles.length; i++) {
      const b = bundles[i]!;
      const ts = tsResults[i]!;
      const py = pyResults[i]!;
      const diffs = compareEvaluations(ts, py);
      if (diffs.length > 0 && disagreements.length < maxDisagreements) {
        const shrunk = await shrinkDisagreement(
          b.spec,
          b.evidence,
          b.context,
          evalPair,
        );
        disagreements.push({
          id: b.id,
          seed: b.seed,
          category: b.category,
          categories: b.categories,
          differences: diffs,
          spec: b.spec,
          evidence: b.evidence,
          context: b.context,
          minimized: {
            spec: shrunk.spec,
            evidence: shrunk.evidence,
            context: shrunk.context,
            reductionSteps: shrunk.reductionSteps,
          },
          typescript: ts,
          python: py,
          typescriptDigest: ts.digests.semanticResolution,
          pythonDigest: py.digests.semanticResolution,
        });
      }
    }

    // Phase B: Stateful lifecycle checkpoints
    const statefulStart = Date.now();
    const collectedCheckpoints: {
      spec: unknown;
      evidence: unknown;
      context: unknown;
      tags: string[];
      commands: string[];
    }[] = [];
    const seenCheckpointKeys = new Set<string>();

    runStatefulLifecycleSuite({
      runs: statefulRuns,
      seed,
      onCheckpoint: (cp) => {
        for (const tag of cp.checkpointTags) {
          tagCounts[tag] = (tagCounts[tag] ?? 0) + 1;
        }
        if (collectedCheckpoints.length >= maxCheckpoints) return;
        const dedupeKey = `${canonicalJson(cp.spec)}|${canonicalJson(cp.evidence)}|${canonicalJson(cp.context)}`;
        if (seenCheckpointKeys.has(dedupeKey)) return;
        seenCheckpointKeys.add(dedupeKey);
        collectedCheckpoints.push({
          spec: cp.spec,
          evidence: cp.evidence,
          context: cp.context,
          tags: cp.checkpointTags,
          commands: cp.commands,
        });
      },
    });

    const cpTs = collectedCheckpoints.map((cp) =>
      evalTs(cp.spec, cp.evidence, cp.context),
    );
    const cpPy = await client.evaluateBatch(
      collectedCheckpoints.map((cp) => ({
        spec: cp.spec,
        evidence: cp.evidence,
        context: cp.context,
      })),
    );
    const statefulDurationMs = Date.now() - statefulStart;

    for (let i = 0; i < collectedCheckpoints.length; i++) {
      const cp = collectedCheckpoints[i]!;
      const ts = cpTs[i]!;
      const py = cpPy[i]!;
      const diffs = compareEvaluations(ts, py);
      if (diffs.length > 0 && disagreements.length < maxDisagreements) {
        const shrunk = await shrinkDisagreement(
          cp.spec,
          cp.evidence,
          cp.context,
          evalPair,
        );
        disagreements.push({
          id: `stateful-cp-${seed}-${i}`,
          seed,
          category: cp.tags[0] ?? 'stateful-lifecycle',
          categories: cp.tags,
          differences: diffs,
          spec: cp.spec,
          evidence: cp.evidence,
          context: cp.context,
          minimized: {
            spec: shrunk.spec,
            evidence: shrunk.evidence,
            context: shrunk.context,
            reductionSteps: shrunk.reductionSteps,
          },
          typescript: ts,
          python: py,
          typescriptDigest: ts.digests.semanticResolution,
          pythonDigest: py.digests.semanticResolution,
          commands: cp.commands,
        });
      }
    }

    if (disagreements.length > 0 && options.artifactDir) {
      await mkdir(options.artifactDir, { recursive: true });
      for (const item of disagreements) {
        await writeFile(
          join(options.artifactDir, `${item.id}.json`),
          `${JSON.stringify(item, null, 2)}\n`,
          'utf8',
        );
      }
    }

    const durationMs = Date.now() - started;
    return {
      seed,
      snapshotRuns: bundles.length,
      statefulRuns,
      statefulCheckpoints: collectedCheckpoints.length,
      statefulCheckpointTags: tagCounts,
      categoryCounts,
      passed: disagreements.length === 0,
      mismatchesCount: disagreements.length,
      durationMs,
      snapshotDurationMs,
      statefulDurationMs,
      snapshotThroughputPerSec: Math.round(
        (bundles.length / Math.max(1, snapshotDurationMs)) * 1000,
      ),
      disagreements,
    };
  } finally {
    await client.close();
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const deep = args.includes('--deep') || process.env.CLAIMLINT_DEEP === '1';
  const json = args.includes('--json');

  const getNumFlag = (name: string): number | undefined => {
    const eq = args.find((a) => a.startsWith(`--${name}=`));
    if (eq) return Number(eq.slice(name.length + 3));
    const idx = args.indexOf(`--${name}`);
    if (idx !== -1 && args[idx + 1] !== undefined) return Number(args[idx + 1]);
    return undefined;
  };
  const getStrFlag = (name: string): string | undefined => {
    const eq = args.find((a) => a.startsWith(`--${name}=`));
    if (eq) return eq.slice(name.length + 3);
    const idx = args.indexOf(`--${name}`);
    if (idx !== -1 && args[idx + 1] !== undefined) return args[idx + 1];
    return undefined;
  };

  const runs = getNumFlag('runs');
  const seed = getNumFlag('seed');
  const statefulRuns = getNumFlag('stateful-runs');
  const artifactDir = getStrFlag('artifact-dir');

  const report = await runDifferentialSuite({
    deep,
    ...(runs !== undefined ? { snapshotRuns: runs } : {}),
    ...(seed !== undefined ? { seed } : {}),
    ...(statefulRuns !== undefined ? { statefulRuns } : {}),
    ...(artifactDir !== undefined ? { artifactDir } : {}),
  });

  if (json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    const lines = [
      `ClaimLint TS vs Python differential verification (${deep ? 'deep' : 'CI'} mode, seed ${report.seed}, ${report.durationMs}ms)`,
      `Snapshots: ${report.snapshotRuns} (${report.snapshotDurationMs}ms, ~${report.snapshotThroughputPerSec} snapshots/sec)`,
      `Stateful lifecycles: ${report.statefulRuns} runs, ${report.statefulCheckpoints} unique checkpoints (${report.statefulDurationMs}ms)`,
      `Status: ${report.passed ? 'PASS' : 'FAIL'} (${report.mismatchesCount} mismatches)`,
      `Categories exercised: ${Object.entries(report.categoryCounts)
        .map(([k, v]) => `${k}=${v}`)
        .join(', ')}`,
      `Stateful checkpoint coverage: ${Object.entries(
        report.statefulCheckpointTags,
      )
        .sort(([a], [b]) => lexical(a, b))
        .map(([k, v]) => `${k}=${v}`)
        .join(', ')}`,
    ];
    for (const d of report.disagreements) {
      lines.push(
        '',
        `MISMATCH ${d.id} [${d.category}] (reduction steps: ${d.minimized?.reductionSteps ?? 0}):`,
        ...d.differences.map((diff) => `  - ${diff}`),
      );
    }
    process.stdout.write(`${lines.join('\n')}\n`);
  }

  if (!report.passed) {
    process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  resolvePath(fileURLToPath(import.meta.url)).toLowerCase() ===
    resolvePath(process.argv[1]).toLowerCase()
) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(
      `Differential harness error: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 2;
  }
}

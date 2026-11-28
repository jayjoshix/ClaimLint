import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson, lexical } from '../src/canonical.js';
import { runStatefulLifecycleSuite } from './stateful.js';
import {
  DEFAULT_CI_SNAPSHOT_RUNS,
  DEFAULT_CI_STATEFUL_RUNS,
  DEFAULT_DIFFERENTIAL_SEED,
  PythonReferenceClient,
  type EvalSummary,
  compareEvaluations,
  evaluateTypeScript,
  generateDifferentialSnapshots,
} from './differential.js';
import { buildTargetedDifferentialCorpus } from './differential-targets.js';
import {
  MutationManifestSchema,
  type MutantSpec,
  defaultManifestPath,
} from './mutation.js';

export type DifferentialLayer =
  'conformance' | 'snapshots' | 'stateful' | 'targeted';

const NON_CONFORMANCE_M2_MUTANTS = new Set([
  'AUTH002',
  'AUTH004',
  'AUTH005',
  'FIN003',
  'FIN004',
  'REV004',
  'REV005',
  'TIME005',
  'TIME006',
  'UNIT001',
  'VAL004',
]);

export interface TargetCaseAudit {
  targetCaseId: string;
  tsBaseline: string;
  pyBaseline: string;
  mutatedTs: string;
  expectedNormativeDivergence: string;
  observedNormativeDiff: string | null;
  killed: boolean;
}

export interface DifferentialMutantResult {
  id: string;
  category: string;
  expectedLayers: string[];
  regressionOnlyInM2: boolean;
  status: 'KILLED' | 'SURVIVED' | 'ERROR';
  killedByGeneratedDiff: boolean;
  killedByTargeted: boolean;
  killedByLayers: DifferentialLayer[];
  firstDiff: string | null;
  firstInputId: string | null;
  targetAudits: TargetCaseAudit[];
  durationMs: number;
}

export interface DifferentialMutationReport {
  seed: number;
  snapshotRuns: number;
  statefulRuns: number;
  statefulCheckpoints: number;
  conformanceVectors: number;
  targetedCases: number;
  targetedBaselineMismatches: number;
  totalMutants: number;
  killedOverall: number;
  killedByGeneratedDiff: number;
  killedByTargeted: number;
  survivedOverall: number;
  erroredOverall: number;
  regressionOnlyTotal: number;
  regressionOnlyCaught: number;
  durationMs: number;
  results: DifferentialMutantResult[];
}

interface TaggedBundle {
  id: string;
  layer: DifferentialLayer;
  targetMutants?: readonly string[];
  expectedDivergence?: string;
  spec: unknown;
  evidence: unknown;
  context: unknown;
}

function repoRoot(): string {
  return fileURLToPath(new URL('..', import.meta.url));
}

function loadConformanceBundles(root: string): TaggedBundle[] {
  const manifestPath = join(root, 'conformance', 'v1', 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    cases: { id: string; path: string }[];
  };
  return manifest.cases.map((entry) => {
    const dir = join(root, 'conformance', 'v1', entry.path);
    return {
      id: `conf-${entry.id}`,
      layer: 'conformance',
      spec: JSON.parse(readFileSync(join(dir, 'claim.json'), 'utf8')),
      evidence: JSON.parse(readFileSync(join(dir, 'evidence.json'), 'utf8')),
      context: JSON.parse(readFileSync(join(dir, 'context.json'), 'utf8')),
    };
  });
}

function loadManifest(path: string): MutantSpec[] {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  return MutationManifestSchema.parse(raw).mutants;
}

const RUNNER_SCRIPT = `
import { readFileSync } from 'node:fs';
import { canonicalJson, lexical } from './src/canonical.js';
import {
  canonicalResolutionResult,
  digestClaimSpec,
  digestEvaluationContext,
  digestEvidenceSet,
  digestResolutionResult,
} from './src/identity.js';
import {
  ClaimSpecV1Schema,
  EvaluationContextSchema,
  EvidenceSetSchema,
} from './src/model.js';
import { resolve } from './src/resolver.js';
import { validateClaim } from './src/validation.js';

function evalOne(spec, evidence, context) {
  const claimSchema = ClaimSpecV1Schema.safeParse(spec);
  const claimVal = validateClaim(spec);
  const evSchema = EvidenceSetSchema.safeParse(evidence);
  const ctxSchema = EvaluationContextSchema.safeParse(context);
  const resolved = resolve(spec, evidence, context);
  return {
    validation: {
      claimSchemaValid: claimSchema.success,
      claimValid: claimVal.valid,
      issueCodes: claimVal.valid ? [] : [...new Set(claimVal.issues.map(i => i.code))].sort(lexical),
      evidenceSchemaValid: evSchema.success,
      contextSchemaValid: ctxSchema.success,
    },
    semantic: canonicalResolutionResult(resolved),
    digests: {
      claimSpec: claimVal.valid ? digestClaimSpec(spec) : null,
      evidenceSet: evSchema.success ? digestEvidenceSet(evidence) : null,
      evaluationContext: ctxSchema.success ? digestEvaluationContext(context) : null,
      semanticResolution: digestResolutionResult(resolved),
    },
  };
}

function summarizeCompact(ev) {
  return ev.validation.claimValid
    ? ev.semantic.status + '/' + ev.semantic.reasonCodes.join(',') +
      (ev.semantic.evidenceUsed.length ? ' used=[' + ev.semantic.evidenceUsed.join(',') + ']' : '') +
      ' schemaOk=' + ev.validation.contextSchemaValid
    : 'INVALID_SPEC[' + ev.validation.issueCodes.join(',') + ']';
}

function firstDiff(ts, py) {
  if (ts.validation.claimSchemaValid !== py.validation.claimSchemaValid)
    return 'claimSchemaValid';
  if (ts.validation.claimValid !== py.validation.claimValid)
    return 'claimValid';
  if (canonicalJson(ts.validation.issueCodes) !== canonicalJson(py.validation.issueCodes))
    return 'issueCodes';
  if (ts.validation.evidenceSchemaValid !== py.validation.evidenceSchemaValid)
    return 'evidenceSchemaValid';
  if (ts.validation.contextSchemaValid !== py.validation.contextSchemaValid)
    return 'contextSchemaValid';
  if (ts.digests.claimSpec !== py.digests.claimSpec)
    return 'digests.claimSpec';
  if (ts.digests.evidenceSet !== py.digests.evidenceSet)
    return 'digests.evidenceSet';
  if (ts.digests.evaluationContext !== py.digests.evaluationContext)
    return 'digests.evaluationContext';
  if (canonicalJson(ts.semantic) !== canonicalJson(py.semantic))
    return 'semantic';
  if (ts.digests.semanticResolution !== py.digests.semanticResolution)
    return 'digests.semanticResolution';
  return null;
}

const data = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const mutantId = process.argv[3];
const layers = new Set();
let first = null;
let firstId = null;
let crashError = null;
const targetObservations = [];

for (let i = 0; i < data.inputs.length; i++) {
  const inp = data.inputs[i];
  const isTargetForMutant =
    inp.layer === 'targeted' &&
    Array.isArray(inp.targetMutants) &&
    inp.targetMutants.includes(mutantId);
  if (layers.has(inp.layer) && !isTargetForMutant) continue;
  let ts;
  try {
    ts = evalOne(inp.spec, inp.evidence, inp.context);
  } catch (err) {
    // Reject runtime crashes/exceptions from counting as normative kills
    if (!crashError) {
      crashError = inp.id + ': throw:' + (err instanceof Error ? err.message : String(err));
    }
    if (isTargetForMutant) {
      targetObservations.push({
        targetCaseId: inp.id,
        mutatedTs: 'THROW:' + (err instanceof Error ? err.message : String(err)),
        observedNormativeDiff: null,
        killed: false,
      });
    }
    continue;
  }
  const d = firstDiff(ts, data.baselines[i]);
  if (d !== null) {
    layers.add(inp.layer);
    if (!first) {
      first = d + ' (TS=' + canonicalJson(ts.semantic) + ' vs PY=' + canonicalJson(data.baselines[i].semantic) + ')';
      firstId = inp.id;
    }
  }
  if (isTargetForMutant) {
    targetObservations.push({
      targetCaseId: inp.id,
      mutatedTs: summarizeCompact(ts),
      observedNormativeDiff: d,
      killed: d !== null,
    });
  }
}
process.stdout.write(JSON.stringify({
  killedByLayers: [...layers],
  firstDiff: first,
  firstInputId: firstId,
  crashError,
  targetObservations,
}));
`;

function summarizeCompactHost(ev: EvalSummary): string {
  return ev.validation.claimValid
    ? `${ev.semantic.status}/${ev.semantic.reasonCodes.join(',')}${ev.semantic.evidenceUsed.length ? ` used=[${ev.semantic.evidenceUsed.join(',')}]` : ''} schemaOk=${ev.validation.contextSchemaValid}`
    : `INVALID_SPEC[${ev.validation.issueCodes.join(',')}]`;
}

export async function runDifferentialMutationSuite(
  options: {
    seed?: number;
    snapshotRuns?: number;
    statefulRuns?: number;
    manifestPath?: string;
  } = {},
): Promise<DifferentialMutationReport> {
  const started = Date.now();
  const root = repoRoot();
  const seed = options.seed ?? DEFAULT_DIFFERENTIAL_SEED;
  const snapshotRuns = options.snapshotRuns ?? DEFAULT_CI_SNAPSHOT_RUNS;
  const statefulRuns = options.statefulRuns ?? DEFAULT_CI_STATEFUL_RUNS;
  const mutants = loadManifest(options.manifestPath ?? defaultManifestPath());

  const conformanceBundles = loadConformanceBundles(root);
  const targetedCases = buildTargetedDifferentialCorpus();
  const targetedBundles: TaggedBundle[] = targetedCases.map((tc) => ({
    id: tc.id,
    layer: 'targeted',
    targetMutants: tc.mutantIds,
    expectedDivergence: tc.expectedNormativeDivergence,
    spec: tc.spec,
    evidence: tc.evidence,
    context: tc.context,
  }));

  const snapshotBundles: TaggedBundle[] = generateDifferentialSnapshots(
    seed,
    snapshotRuns,
  ).map((b) => ({
    id: b.id,
    layer: 'snapshots',
    spec: b.spec,
    evidence: b.evidence,
    context: b.context,
  }));

  const statefulBundles: TaggedBundle[] = [];
  const seenKeys = new Set<string>();
  let cpIdx = 0;
  runStatefulLifecycleSuite({
    runs: statefulRuns,
    seed,
    onCheckpoint: (cp) => {
      const key = `${canonicalJson(cp.spec)}|${canonicalJson(cp.evidence)}|${canonicalJson(cp.context)}`;
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      statefulBundles.push({
        id: `stateful-cp-${cpIdx++}`,
        layer: 'stateful',
        spec: cp.spec,
        evidence: cp.evidence,
        context: cp.context,
      });
    },
  });

  const allInputs = [
    ...targetedBundles,
    ...conformanceBundles,
    ...snapshotBundles,
    ...statefulBundles,
  ];

  // Evaluate unmutated Python reference ONCE across the entire corpus,
  // and verify 0 unmutated TS-vs-Python disagreements across targeted cases.
  const client = new PythonReferenceClient(root);
  let baselines: EvalSummary[];
  try {
    baselines = await client.evaluateBatch(
      allInputs.map((b) => ({
        spec: b.spec,
        evidence: b.evidence,
        context: b.context,
      })),
    );
  } finally {
    await client.close();
  }

  let targetedBaselineMismatches = 0;
  const targetBaselineMeta = new Map<
    string,
    { tsBaseline: string; pyBaseline: string; expectedDivergence: string }
  >();
  for (let i = 0; i < targetedBundles.length; i++) {
    const tb = targetedBundles[i]!;
    const pyBase = baselines[i]!;
    const tsBase = evaluateTypeScript(tb.spec, tb.evidence, tb.context);
    if (compareEvaluations(tsBase, pyBase).length > 0) {
      targetedBaselineMismatches++;
    }
    targetBaselineMeta.set(tb.id, {
      tsBaseline: summarizeCompactHost(tsBase),
      pyBaseline: summarizeCompactHost(pyBase),
      expectedDivergence: tb.expectedDivergence ?? '',
    });
  }

  const stageDir = join(tmpdir(), `claimlint-diff-mut-${Date.now()}`);
  mkdirSync(stageDir, { recursive: true });
  try {
    cpSync(join(root, 'src'), join(stageDir, 'src'), { recursive: true });
    cpSync(join(root, 'schemas'), join(stageDir, 'schemas'), {
      recursive: true,
    });
    cpSync(join(root, 'canonical'), join(stageDir, 'canonical'), {
      recursive: true,
    });
    writeFileSync(
      join(stageDir, 'package.json'),
      JSON.stringify({ name: 'claimlint-diff-mut-sandbox', type: 'module' }),
      'utf8',
    );
    symlinkSync(
      join(root, 'node_modules'),
      join(stageDir, 'node_modules'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    const runnerPath = join(stageDir, 'eval-mutant.ts');
    writeFileSync(runnerPath, RUNNER_SCRIPT, 'utf8');
    const payloadPath = join(stageDir, 'corpus.json');
    writeFileSync(
      payloadPath,
      JSON.stringify({ inputs: allInputs, baselines }),
      'utf8',
    );

    const originals = new Map<string, string>();
    for (const m of mutants) {
      for (const p of m.patches) {
        if (!originals.has(p.file)) {
          originals.set(p.file, readFileSync(join(stageDir, p.file), 'utf8'));
        }
      }
    }

    const results: DifferentialMutantResult[] = [];
    for (const m of mutants) {
      const mStart = Date.now();
      const regressionOnlyInM2 = NON_CONFORMANCE_M2_MUTANTS.has(m.id);
      const touched = new Set<string>();
      try {
        for (const p of m.patches) {
          const curPath = join(stageDir, p.file);
          const curContent = readFileSync(curPath, 'utf8');
          if (!curContent.includes(p.target)) {
            throw new Error(`Patch target missing in ${p.file} for ${m.id}`);
          }
          writeFileSync(
            curPath,
            curContent.replace(p.target, () => p.replacement),
            'utf8',
          );
          touched.add(p.file);
        }

        const run = spawnSync(
          process.execPath,
          ['--import', 'tsx', runnerPath, payloadPath, m.id],
          {
            cwd: stageDir,
            encoding: 'utf8',
            timeout: 30000,
          },
        );

        if (run.error || run.status !== 0) {
          results.push({
            id: m.id,
            category: m.category,
            expectedLayers: m.expectedLayers,
            regressionOnlyInM2,
            status: 'ERROR',
            killedByGeneratedDiff: false,
            killedByTargeted: false,
            killedByLayers: [],
            firstDiff: run.stderr || run.error?.message || `exit=${run.status}`,
            firstInputId: null,
            targetAudits: [],
            durationMs: Date.now() - mStart,
          });
          continue;
        }

        const parsed = JSON.parse(run.stdout) as {
          killedByLayers: DifferentialLayer[];
          firstDiff: string | null;
          firstInputId: string | null;
          crashError: string | null;
          targetObservations: {
            targetCaseId: string;
            mutatedTs: string;
            observedNormativeDiff: string | null;
            killed: boolean;
          }[];
        };
        if (parsed.crashError !== null) {
          results.push({
            id: m.id,
            category: m.category,
            expectedLayers: m.expectedLayers,
            regressionOnlyInM2,
            status: 'ERROR',
            killedByGeneratedDiff: false,
            killedByTargeted: false,
            killedByLayers: [],
            firstDiff: parsed.crashError,
            firstInputId: null,
            targetAudits: [],
            durationMs: Date.now() - mStart,
          });
          continue;
        }

        const killedByLayers = [...parsed.killedByLayers].sort(lexical);
        const killedByGeneratedDiff =
          killedByLayers.includes('snapshots') ||
          killedByLayers.includes('stateful');
        const killedByTargeted = killedByLayers.includes('targeted');
        const targetAudits: TargetCaseAudit[] = parsed.targetObservations.map(
          (obs) => {
            const meta = targetBaselineMeta.get(obs.targetCaseId)!;
            return {
              targetCaseId: obs.targetCaseId,
              tsBaseline: meta.tsBaseline,
              pyBaseline: meta.pyBaseline,
              mutatedTs: obs.mutatedTs,
              expectedNormativeDivergence: meta.expectedDivergence,
              observedNormativeDiff: obs.observedNormativeDiff,
              killed: obs.killed,
            };
          },
        );

        results.push({
          id: m.id,
          category: m.category,
          expectedLayers: m.expectedLayers,
          regressionOnlyInM2,
          status: killedByLayers.length > 0 ? 'KILLED' : 'SURVIVED',
          killedByGeneratedDiff,
          killedByTargeted,
          killedByLayers,
          firstDiff: parsed.firstDiff,
          firstInputId: parsed.firstInputId,
          targetAudits,
          durationMs: Date.now() - mStart,
        });
      } finally {
        for (const file of touched) {
          const orig = originals.get(file);
          if (orig !== undefined) {
            writeFileSync(join(stageDir, file), orig, 'utf8');
          }
        }
      }
    }

    const killedOverall = results.filter((r) => r.status === 'KILLED').length;
    const killedByGeneratedDiff = results.filter(
      (r) => r.killedByGeneratedDiff,
    ).length;
    const killedByTargeted = results.filter((r) => r.killedByTargeted).length;
    const survivedOverall = results.filter(
      (r) => r.status === 'SURVIVED',
    ).length;
    const erroredOverall = results.filter((r) => r.status === 'ERROR').length;
    const regOnly = results.filter((r) => r.regressionOnlyInM2);

    return {
      seed,
      snapshotRuns: snapshotBundles.length,
      statefulRuns,
      statefulCheckpoints: statefulBundles.length,
      conformanceVectors: conformanceBundles.length,
      targetedCases: targetedBundles.length,
      targetedBaselineMismatches,
      totalMutants: results.length,
      killedOverall,
      killedByGeneratedDiff,
      killedByTargeted,
      survivedOverall,
      erroredOverall,
      regressionOnlyTotal: regOnly.length,
      regressionOnlyCaught: regOnly.filter((r) => r.status === 'KILLED').length,
      durationMs: Date.now() - started,
      results,
    };
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const report = await runDifferentialMutationSuite();
  if (json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }

  const lines = [
    `ClaimLint differential mutation verification (seed ${report.seed}, ${report.durationMs}ms)`,
    `Corpus: targeted=${report.targetedCases} (baseline mismatches=${report.targetedBaselineMismatches}), conformance=${report.conformanceVectors}, snapshots=${report.snapshotRuns}, statefulCheckpoints=${report.statefulCheckpoints} (${report.statefulRuns} runs)`,
    `Overall: ${report.killedOverall}/${report.totalMutants} killed (generated snapshots+stateful=${report.killedByGeneratedDiff}/${report.totalMutants}, targeted=${report.killedByTargeted}/${report.totalMutants}), ${report.survivedOverall} survived, ${report.erroredOverall} errored`,
    `Milestone-2 regression-only mutants caught by differential testing: ${report.regressionOnlyCaught}/${report.regressionOnlyTotal}`,
    '',
  ];
  for (const r of report.results) {
    const tag = r.regressionOnlyInM2 ? ' [M2-reg-only]' : '';
    const audit = r.targetAudits[0];
    const targetInfo = audit
      ? ` target=${audit.targetCaseId}[TS:${audit.tsBaseline} | PY:${audit.pyBaseline} -> MUT:${audit.mutatedTs}]`
      : '';
    lines.push(
      `${r.status.padEnd(8)} ${r.id.padEnd(8)} (${r.category})${tag} layers=[${r.killedByLayers.join(',')}] first=${r.firstInputId ?? '-'}${targetInfo}`,
    );
  }
  process.stdout.write(`${lines.join('\n')}\n`);

  if (
    report.erroredOverall > 0 ||
    report.survivedOverall > 0 ||
    report.targetedBaselineMismatches > 0
  ) {
    process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  resolvePath(fileURLToPath(import.meta.url)).toLowerCase() ===
    resolvePath(process.argv[1]).toLowerCase()
) {
  await main();
}

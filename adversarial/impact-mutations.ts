import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve as resolvePath } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export interface ImpactMutantSpec {
  id: string;
  description: string;
  target: string;
  replacement: string;
}

export interface ImpactMutantResult {
  id: string;
  description: string;
  status: 'KILLED' | 'SURVIVED' | 'ERROR';
  exitCode: number | null;
  detail: string;
}

export interface ImpactMutationReport {
  total: number;
  killed: number;
  survived: number;
  errored: number;
  results: ImpactMutantResult[];
}

export const IMPACT_MUTANTS: ImpactMutantSpec[] = [
  {
    id: 'IMP-MUT-01',
    description: 'Ignore evidenceUsed divergence in evaluateBoth',
    target:
      '    diverges: digestResolutionResult(oldSem) !== digestResolutionResult(newSem),',
    replacement:
      '    diverges: canonicalJson({ status: oldSem.status, terminal: oldSem.terminal, payout: oldSem.payout, reviewProcessId: oldSem.reviewProcessId, reasonCodes: oldSem.reasonCodes }) !== canonicalJson({ status: newSem.status, terminal: newSem.terminal, payout: newSem.payout, reviewProcessId: newSem.reviewProcessId, reasonCodes: newSem.reasonCodes }),',
  },
  {
    id: 'IMP-MUT-02',
    description: 'Ignore payout change during impact classification',
    target:
      '  if (canonicalJson(oldSem.payout) !== canonicalJson(newSem.payout)) {',
    replacement:
      '  if (false && canonicalJson(oldSem.payout) !== canonicalJson(newSem.payout)) {',
  },
  {
    id: 'IMP-MUT-03',
    description: 'Treat cosmetic /title edit as structural ENTITY_CHANGE delta',
    target: "  checkCosmetic('/title', oldSpec.title, newSpec.title);",
    replacement:
      "  checkField('cosmetic-title', 'ENTITY_CHANGE', '/title', oldSpec.title, newSpec.title);",
  },
  {
    id: 'IMP-MUT-04',
    description: 'Disable witness minimization check inside shrinker',
    target: 'function strictlySmaller(a: number[], b: number[]): boolean {',
    replacement:
      'function strictlySmaller(_a: number[], _b: number[]): boolean {\n  return false;',
  },
  {
    id: 'IMP-MUT-05',
    description:
      'Drop actually relevant deltas during delta relevance reduction',
    target: '      if (digestResolutionResult(patchedSem) === newSemDigest) {',
    replacement:
      '      if (true || digestResolutionResult(patchedSem) === newSemDigest) {',
  },
  {
    id: 'IMP-MUT-06',
    description: 'Skip oldSpecDigest check in replayImpactWitness',
    target: '  if (witnessInput.oldSpecDigest !== oldSpecDigest) {',
    replacement:
      '  if (false && witnessInput.oldSpecDigest !== oldSpecDigest) {',
  },
];

const PROBE_SCRIPT = `
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  analyzeImpact,
  classifyImpact,
  IMPACT_FORMAT_VERSION,
  replayImpactWitness,
} from './src/impact.js';

const base = JSON.parse(readFileSync(join(process.cwd(), 'examples/impact/claim-v1.json'), 'utf8'));
const failures = [];

// 1. Source priority swap with identical outcomes must still diverge ONLY on evidenceUsed
{
  const a = structuredClone(base);
  const b = structuredClone(base);
  b.sources[0].priority = 2;
  b.sources[1].priority = 1;
  const res = analyzeImpact(a, b, { runs: 100 });
  if (res.status !== 'DIFFERENCE_FOUND' || !res.witness) {
    failures.push('check-1a: expected DIFFERENCE_FOUND for priority swap');
  } else if (!res.witness.impactClasses.includes('EVIDENCE_SELECTION_CHANGE')) {
    failures.push('check-1a: expected EVIDENCE_SELECTION_CHANGE');
  }

  // Construct an authority-only witness where ONLY evidenceUsed differs (same YES status & payout)
  const history = {
    evidence: {
      observations: [
        {
          id: 'obs-1',
          entityId: a.reference.entityId,
          metricId: a.reference.metricId,
          definitionId: a.reference.definitionId,
          reportingPeriod: a.reference.reportingPeriod,
          sourceId: a.sources[0].id,
          value: '105',
          unit: a.reference.unit,
          status: 'final',
          publishedAt: a.timing.observationEnd,
          availableAt: a.timing.observationEnd,
        },
        {
          id: 'obs-2',
          entityId: a.reference.entityId,
          metricId: a.reference.metricId,
          definitionId: a.reference.definitionId,
          reportingPeriod: a.reference.reportingPeriod,
          sourceId: a.sources[1].id,
          value: '106',
          unit: a.reference.unit,
          status: 'final',
          publishedAt: a.timing.observationEnd,
          availableAt: a.timing.observationEnd,
        },
      ],
      events: [],
    },
    context: { asOf: a.timing.settlementAt },
  };
  const oldResult = {
    status: 'YES',
    terminal: true,
    payout: { amount: '1', currency: 'USD' },
    reasonCodes: ['CONDITION_EVALUATED'],
    evidenceUsed: ['obs-1'],
  };
  const newResult = {
    status: 'YES',
    terminal: true,
    payout: { amount: '1', currency: 'USD' },
    reasonCodes: ['CONDITION_EVALUATED'],
    evidenceUsed: ['obs-2'],
  };
  const classified = classifyImpact(oldResult, newResult, history, a, b);
  const authorityOnlyWitness = {
    formatVersion: IMPACT_FORMAT_VERSION,
    oldSpecDigest: res.oldSpecDigest,
    newSpecDigest: res.newSpecDigest,
    seed: 1,
    searchProfile: 'default',
    searchMode: 'directed-snapshot',
    structuralDelta: res.structuralDelta,
    history,
    oldResult,
    newResult,
    primaryImpact: classified.primaryImpact,
    impactClasses: classified.impactClasses,
    shrink: {
      initialObservations: 2,
      shrunkObservations: 2,
      initialEvents: 0,
      shrunkEvents: 0,
      initialCommands: 0,
      shrunkCommands: 0,
      reductionSteps: 0,
      minimality: '1-minimal-under-configured-shrink-passes',
    },
    deltaReduction: {
      relevantChanges: res.structuralDelta,
      irrelevantForThisWitness: [],
      note: 'Authority-only witness.',
    },
    referenceVerification: { verified: false, mode: 'typescript-only' },
  };
  const authReplay = replayImpactWitness(authorityOnlyWitness, a, b);
  if (!authReplay.valid || authReplay.status !== 'REPLAY_CONFIRMED') {
    failures.push('check-1b: authority-only evidenceUsed witness failed replay: ' + authReplay.failures.join('; '));
  }
}

// 2. Payout change within [0, 1] must classify PAYOUT_CHANGE
{
  const a = structuredClone(base);
  const b = structuredClone(base);
  b.payout.yes = '0.75';
  const res = analyzeImpact(a, b, { runs: 100 });
  if (res.status !== 'DIFFERENCE_FOUND' || !res.witness?.impactClasses.includes('PAYOUT_CHANGE')) {
    failures.push('check-2: expected PAYOUT_CHANGE classification');
  }
}

// 3. Cosmetic title change must yield zero structural deltas and NO_SEMANTIC_SPEC_CHANGE
{
  const a = structuredClone(base);
  const b = structuredClone(base);
  b.title = 'Meridian Q1 2027 Renamed Cosmetic Copy';
  const res = analyzeImpact(a, b, { runs: 50 });
  if (res.status !== 'NO_SEMANTIC_SPEC_CHANGE' || res.structuralDelta.length !== 0 || res.cosmeticChanges.length !== 1) {
    failures.push('check-3: cosmetic change leaked into structuralDelta or did not short-circuit');
  }
}

// 4. Shrunk corrections witness must reduce initial sequence and pass replay
{
  const a = structuredClone(base);
  const b = structuredClone(base);
  b.policies.corrections = 'freezeAtDetermination';
  const res = analyzeImpact(a, b, { runs: 100 });
  if (res.status !== 'DIFFERENCE_FOUND' || !res.witness) {
    failures.push('check-4: corrections change not detected');
  } else {
    if (res.witness.shrink.shrunkObservations !== 1 || res.witness.shrink.reductionSteps < 1) {
      failures.push('check-4: witness failed to shrink from initial multi-step sequence');
    }
    const replay = replayImpactWitness(res.witness, a, b);
    if (!replay.valid || replay.status !== 'REPLAY_CONFIRMED') {
      failures.push('check-4: witness failed replay: ' + replay.failures.join('; '));
    }
  }
}

// 5. Delta relevance reduction must preserve witness-relevant /condition/comparator
{
  const a = structuredClone(base);
  const b = structuredClone(base);
  b.condition.comparator = '>=';
  b.policies.rounding.mode = 'halfEven';
  const res = analyzeImpact(a, b, { runs: 100 });
  const rel = res.witness?.deltaReduction.relevantForThisWitness.map((d) => d.path) ?? [];
  if (!rel.includes('/condition/comparator')) {
    failures.push('check-5: expected /condition/comparator in relevantForThisWitness, got ' + JSON.stringify(rel));
  }
}

// 6. Replay must reject stale/re-titled spec via oldSpecDigest mismatch
{
  const a = structuredClone(base);
  const b = structuredClone(base);
  b.condition.comparator = '>=';
  const res = analyzeImpact(a, b, { runs: 50 });
  const aRenamed = structuredClone(a);
  aRenamed.title = 'Stale Copy With Same Semantics';
  const replay = replayImpactWitness(res.witness, aRenamed, b);
  if (replay.valid || replay.status !== 'REPLAY_MISMATCH') {
    failures.push('check-6: replay accepted stale oldSpecDigest');
  }
}

if (failures.length > 0) {
  console.error(failures.join('\\n'));
  process.exit(1);
}
console.log('IMPACT_SELF_PROBE_OK');
`;

function repoRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolvePath(here, '..');
}

function runProbeInTempWorkspace(
  root: string,
  mutant?: ImpactMutantSpec,
): { exitCode: number | null; output: string } {
  const workDir = mkdtempSync(join(tmpdir(), 'claimlint-impact-mut-'));
  try {
    mkdirSync(join(workDir, 'examples', 'impact'), { recursive: true });
    cpSync(join(root, 'src'), join(workDir, 'src'), { recursive: true });
    cpSync(
      join(root, 'examples', 'impact', 'claim-v1.json'),
      join(workDir, 'examples', 'impact', 'claim-v1.json'),
    );
    cpSync(join(root, 'package.json'), join(workDir, 'package.json'));
    cpSync(join(root, 'tsconfig.json'), join(workDir, 'tsconfig.json'));
    symlinkSync(
      join(root, 'node_modules'),
      join(workDir, 'node_modules'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    if (mutant) {
      const impactPath = join(workDir, 'src', 'impact.ts');
      const source = readFileSync(impactPath, 'utf8');
      if (!source.includes(mutant.target)) {
        return {
          exitCode: 2,
          output: `Target snippet not found for ${mutant.id}`,
        };
      }
      writeFileSync(
        impactPath,
        source.replace(mutant.target, mutant.replacement),
        'utf8',
      );
    }

    const probePath = join(workDir, '_impact_mutation_probe.ts');
    writeFileSync(probePath, PROBE_SCRIPT, 'utf8');

    const child = spawnSync(process.execPath, ['--import', 'tsx', probePath], {
      cwd: workDir,
      encoding: 'utf8',
      timeout: 30000,
    });
    return {
      exitCode: child.status,
      output: `${child.stdout ?? ''}${child.stderr ?? ''}`.trim(),
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

export function runImpactMutationSuite(): ImpactMutationReport {
  const root = repoRoot();
  const baseline = runProbeInTempWorkspace(root);
  if (baseline.exitCode !== 0) {
    throw new Error(
      `Baseline impact self-probe failed (${baseline.exitCode}): ${baseline.output}`,
    );
  }

  const results: ImpactMutantResult[] = IMPACT_MUTANTS.map((mutant) => {
    const res = runProbeInTempWorkspace(root, mutant);
    if (res.exitCode === 2) {
      return {
        id: mutant.id,
        description: mutant.description,
        status: 'ERROR',
        exitCode: res.exitCode,
        detail: res.output,
      };
    }
    return {
      id: mutant.id,
      description: mutant.description,
      status: res.exitCode === 0 ? 'SURVIVED' : 'KILLED',
      exitCode: res.exitCode,
      detail: res.output,
    };
  });

  const killed = results.filter((r) => r.status === 'KILLED').length;
  const survived = results.filter((r) => r.status === 'SURVIVED').length;
  const errored = results.filter((r) => r.status === 'ERROR').length;

  return {
    total: results.length,
    killed,
    survived,
    errored,
    results,
  };
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const report = runImpactMutationSuite();
  console.log(JSON.stringify(report, null, 2));
  if (report.survived > 0 || report.errored > 0) {
    process.exitCode = 1;
  }
}

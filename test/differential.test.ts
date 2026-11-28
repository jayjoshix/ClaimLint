import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  canonicalResolutionResult,
  digestResolutionResult,
} from '../src/identity.js';
import {
  DEFAULT_DIFFERENTIAL_SEED,
  DIFFERENTIAL_CATEGORIES,
  DifferentialProtocolError,
  PythonReferenceClient,
  compareEvaluations,
  evaluateTypeScript,
  runDifferentialSuite,
} from '../adversarial/differential.js';
import { buildTargetedDifferentialCorpus } from '../adversarial/differential-targets.js';
import { readFileSync } from 'node:fs';

test('differential suite finds 0 TS vs Python disagreements across conformance, snapshots, and stateful lifecycles', async () => {
  const report = await runDifferentialSuite({
    seed: DEFAULT_DIFFERENTIAL_SEED,
    snapshotRuns: 300,
    statefulRuns: 40,
  });

  assert.equal(report.passed, true);
  assert.equal(report.mismatchesCount, 0);
  assert.equal(report.snapshotRuns, 300);
  assert.equal(report.statefulRuns, 40);
  assert.ok(report.statefulCheckpoints > 50);

  for (const cat of DIFFERENTIAL_CATEGORIES) {
    assert.ok(
      report.categoryCounts[cat] > 0,
      `Expected category ${cat} to be exercised in differential run`,
    );
  }
});

test('differential shrinker minimizes a deliberate TS semantic bug and writes replayable artifact', async () => {
  const artDir = join(tmpdir(), `claimlint-diff-test-${Date.now()}`);
  mkdirSync(artDir, { recursive: true });
  try {
    const faultyTsEvaluator = (
      spec: unknown,
      evidence: unknown,
      context: unknown,
    ) => {
      const base = evaluateTypeScript(spec, evidence, context);
      const cond =
        spec !== null && typeof spec === 'object' && 'condition' in spec
          ? (spec as { condition?: { comparator?: string } }).condition
          : undefined;
      if (
        cond?.comparator === '<' &&
        base.semantic.status === 'NO' &&
        base.semantic.reasonCodes[0] === 'CONDITION_EVALUATED'
      ) {
        const mutated = {
          ...base.semantic,
          status: 'YES' as const,
          payout: base.semantic.payout
            ? { ...base.semantic.payout, amount: '999' }
            : { currency: 'USD' as const, amount: '999' },
        };
        const canonical = canonicalResolutionResult({
          engineVersion: '0.1.1',
          ...mutated,
          trace: [],
        });
        return {
          ...base,
          semantic: canonical,
          digests: {
            ...base.digests,
            semanticResolution: digestResolutionResult({
              engineVersion: '0.1.1',
              ...canonical,
              trace: [],
            }),
          },
        };
      }
      return base;
    };

    const report = await runDifferentialSuite({
      seed: DEFAULT_DIFFERENTIAL_SEED,
      snapshotRuns: 200,
      statefulRuns: 0,
      maxDisagreements: 1,
      artifactDir: artDir,
      tsEvaluator: faultyTsEvaluator,
    });

    assert.equal(report.passed, false);
    assert.equal(report.disagreements.length, 1);
    const first = report.disagreements[0]!;
    assert.ok(first.differences.some((d) => d.startsWith('semantic:')));
    assert.ok(first.minimized !== undefined);
    assert.ok(first.minimized.reductionSteps >= 1);
    assert.ok(existsSync(join(artDir, `${first.id}.json`)));
  } finally {
    rmSync(artDir, { recursive: true, force: true });
  }
});

test('PythonReferenceClient rejects with DifferentialProtocolError on broken executable', async () => {
  const client = new PythonReferenceClient(
    undefined,
    'nonexistent-claimlint-python-executable-xyz',
  );
  try {
    await assert.rejects(
      async () => {
        await client.evaluateBatch([{ spec: {}, evidence: {}, context: {} }]);
      },
      (err: unknown) => err instanceof DifferentialProtocolError,
    );
  } finally {
    await client.close();
  }
});

test('targeted differential corpus covers all 35 mutants with 0 TS-vs-Python disagreements', async () => {
  const manifest = JSON.parse(
    readFileSync(
      new URL('../mutation/v1/manifest.json', import.meta.url),
      'utf8',
    ),
  ) as { mutants: { id: string }[] };
  const corpus = buildTargetedDifferentialCorpus();
  const coveredMutants = new Set(corpus.flatMap((c) => [...c.mutantIds]));
  for (const m of manifest.mutants) {
    assert.ok(
      coveredMutants.has(m.id),
      `Expected targeted differential corpus to cover mutant ${m.id}`,
    );
  }

  const client = new PythonReferenceClient();
  try {
    const pyResults = await client.evaluateBatch(
      corpus.map((c) => ({
        spec: c.spec,
        evidence: c.evidence,
        context: c.context,
      })),
    );
    for (let i = 0; i < corpus.length; i++) {
      const c = corpus[i]!;
      const ts = evaluateTypeScript(c.spec, c.evidence, c.context);
      const diffs = compareEvaluations(ts, pyResults[i]!);
      assert.deepEqual(
        diffs,
        [],
        `Targeted differential case ${c.id} disagreed: ${diffs.join('; ')}`,
      );
    }
  } finally {
    await client.close();
  }
});

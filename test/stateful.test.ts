import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cp,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_CI_LIFECYCLE_RUNS,
  DEFAULT_STATEFUL_SEED,
  LIFECYCLE_INVARIANTS,
  runStatefulLifecycleSuite,
  type StatefulSuiteReport,
} from '../adversarial/stateful.js';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

test('lifecycle invariant catalogue has unique IDs, codes, and complete specifications', () => {
  assert.equal(LIFECYCLE_INVARIANTS.length, 11);
  assert.equal(
    new Set(LIFECYCLE_INVARIANTS.map((i) => i.id)).size,
    LIFECYCLE_INVARIANTS.length,
  );
  assert.equal(
    new Set(LIFECYCLE_INVARIANTS.map((i) => i.code)).size,
    LIFECYCLE_INVARIANTS.length,
  );
  for (const inv of LIFECYCLE_INVARIANTS) {
    assert.ok(inv.scope.trim());
    assert.ok(inv.preconditions.trim());
    assert.ok(inv.assertion.trim());
    assert.ok(inv.exclusions.trim());
  }
});

test('stateful lifecycle suite passes 400 runs and exercises all 17 coverage categories', () => {
  const report = runStatefulLifecycleSuite({
    runs: DEFAULT_CI_LIFECYCLE_RUNS,
    seed: DEFAULT_STATEFUL_SEED,
  });
  assert.equal(report.passed, true, report.counterexample?.error);
  assert.equal(report.runsExecuted, DEFAULT_CI_LIFECYCLE_RUNS);
  for (const [category, hit] of Object.entries(report.coverage)) {
    assert.equal(hit, true, `Uncovered lifecycle category: ${category}`);
  }
});

test('stateful lifecycle execution is deterministic for identical seed and run count', () => {
  const a = runStatefulLifecycleSuite({ runs: 40, seed: 99123 });
  const b = runStatefulLifecycleSuite({ runs: 40, seed: 99123 });
  assert.equal(a.passed, b.passed);
  assert.equal(a.runsExecuted, b.runsExecuted);
  assert.deepEqual(a.coverage, b.coverage);
});

test('stateful counterexamples shrink cleanly and replay deterministically by seed and path', async () => {
  const tempDir = await mkdtemp(join(tmpdir(), 'claimlint-stateful-replay-'));
  try {
    await Promise.all([
      cp(join(REPO_ROOT, 'src'), join(tempDir, 'src'), { recursive: true }),
      cp(join(REPO_ROOT, 'adversarial'), join(tempDir, 'adversarial'), {
        recursive: true,
      }),
      cp(join(REPO_ROOT, 'package.json'), join(tempDir, 'package.json')),
      symlink(
        join(REPO_ROOT, 'node_modules'),
        join(tempDir, 'node_modules'),
        process.platform === 'win32' ? 'junction' : 'dir',
      ),
    ]);

    // Inject a genuine finality defect (ignore freezeAtDetermination cutoff -> always decisionAt)
    const resolverPath = join(tempDir, 'src', 'resolver.ts');
    const resolverSrc = (await readFile(resolverPath, 'utf8')).replaceAll(
      '\r\n',
      '\n',
    );
    const brokenResolver = resolverSrc.replace(
      "  const cutoff =\n    policies.corrections === 'freezeAtDetermination'\n      ? spec.timing.determinationAt\n      : policies.corrections === 'latestUntilSettlement' ||\n          policies.corrections === 'review'\n        ? spec.timing.settlementAt\n        : decisionAt;",
      '  const cutoff = decisionAt;',
    );
    assert.notEqual(brokenResolver, resolverSrc);
    await writeFile(resolverPath, brokenResolver, 'utf8');

    const runInTemp = (extraArgs: string[]): StatefulSuiteReport => {
      const exec = spawnSync(
        process.execPath,
        ['--import', 'tsx', 'adversarial/stateful.ts', '--json', ...extraArgs],
        {
          cwd: tempDir,
          encoding: 'utf8',
          timeout: 60000,
        },
      );
      assert.equal(exec.error, undefined, exec.error?.message);
      assert.equal(exec.status, 1, `stderr: ${exec.stderr}`);
      assert.equal(exec.stderr, '');
      return JSON.parse(exec.stdout) as StatefulSuiteReport;
    };

    const initial = runInTemp(['--runs=350', '--seed=20261127']);
    assert.equal(initial.passed, false);
    assert.ok(initial.counterexample);
    assert.ok(initial.counterexample.path.length > 0);
    assert.ok(initial.counterexample.commands.length > 0);
    assert.ok(initial.counterexample.commands.length <= 15);

    const replay = runInTemp([
      '--runs=350',
      `--seed=${initial.counterexample.seed}`,
      `--path=${initial.counterexample.path}`,
    ]);
    assert.equal(replay.passed, false);
    assert.deepEqual(
      replay.counterexample?.commands,
      initial.counterexample.commands,
    );
    assert.equal(replay.counterexample?.error, initial.counterexample.error);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

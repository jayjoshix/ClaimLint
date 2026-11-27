import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  MutationHarnessError,
  MutationManifestSchema,
  defaultManifestPath,
  runMutationSuite,
} from '../adversarial/mutation.js';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

test('V1 mutation manifest has >= 20 unique, non-overlapping semantic mutants', async () => {
  const raw = JSON.parse(
    await readFile(defaultManifestPath(), 'utf8'),
  ) as unknown;
  const parsed = MutationManifestSchema.parse(raw);
  assert.ok(parsed.mutants.length >= 20);
  assert.equal(
    new Set(parsed.mutants.map((m) => m.id)).size,
    parsed.mutants.length,
  );

  const cache = new Map<string, string>();
  for (const mutant of parsed.mutants) {
    assert.equal(mutant.expectedStatus, 'KILLED');
    for (const patch of mutant.patches) {
      assert.notEqual(patch.target, patch.replacement);
      const src =
        cache.get(patch.file) ??
        (await readFile(join(REPO_ROOT, patch.file), 'utf8')).replaceAll(
          '\r\n',
          '\n',
        );
      cache.set(patch.file, src);
      const first = src.indexOf(patch.target);
      assert.ok(first >= 0, `${mutant.id} target not found in ${patch.file}`);
      assert.equal(
        src.indexOf(patch.target, first + 1),
        -1,
        `${mutant.id} target is ambiguous in ${patch.file}`,
      );
    }
  }
});

test('mutation harness reports benign dummy mutants as SURVIVED and compile errors as ERROR', async () => {
  const tempDir = await mkdtemp(join(tmpdir(), 'claimlint-mut-selftest-'));
  try {
    const dummyManifest = {
      catalogueVersion: '1.0',
      schemaVersion: '1.0',
      mutants: [
        {
          id: 'DUMMY_SURVIVE',
          category: 'self-test',
          description: 'Benign comment edit must survive.',
          rationale: 'Verify harness does not trivially kill valid code.',
          targetRule: 'none',
          expectedStatus: 'SURVIVED',
          expectedLayers: [],
          patches: [
            {
              file: 'src/time.ts',
              target:
                '/** Inputs require an explicit offset; the model never consults a system clock. */',
              replacement:
                '/** Benign comment mutation for harness self-test. */',
            },
          ],
        },
        {
          id: 'DUMMY_COMPILE_ERR',
          category: 'self-test',
          description: 'Type error must be marked ERROR, never KILLED.',
          rationale: 'Verify compile failures do not inflate mutation score.',
          targetRule: 'none',
          expectedStatus: 'KILLED',
          expectedLayers: [],
          patches: [
            {
              file: 'src/resolver.ts',
              target: "    case '>':\n      return comparison > 0;",
              replacement: "    case '>':\n      return 'not-a-boolean';",
            },
          ],
        },
      ],
    };
    const manifestPath = join(tempDir, 'manifest.json');
    await writeFile(manifestPath, JSON.stringify(dummyManifest), 'utf8');

    const report = await runMutationSuite({
      manifestPath,
      statefulRuns: 20,
      concurrency: 2,
    });
    assert.equal(report.total, 2);
    assert.equal(report.killed, 0);
    assert.equal(report.survived, 1);
    assert.equal(report.errored, 1);

    const survivor = report.results.find((r) => r.id === 'DUMMY_SURVIVE');
    assert.equal(survivor?.status, 'SURVIVED');
    assert.deepEqual(survivor?.killedBy, []);

    const errored = report.results.find((r) => r.id === 'DUMMY_COMPILE_ERR');
    assert.equal(errored?.status, 'ERROR');
    assert.deepEqual(errored?.killedBy, []);
    assert.match(errored?.error ?? '', /TypeScript compilation failed/);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test('mutation harness rejects duplicate IDs, unknown mutant selection, and invalid CLI args', async () => {
  const tempDir = await mkdtemp(join(tmpdir(), 'claimlint-mut-errors-'));
  try {
    const dupManifest = {
      catalogueVersion: '1.0',
      schemaVersion: '1.0',
      mutants: [
        {
          id: 'DUP001',
          category: 'self-test',
          description: 'First',
          rationale: 'r',
          targetRule: 't',
          expectedStatus: 'KILLED',
          expectedLayers: [],
          patches: [{ file: 'src/time.ts', target: 'a', replacement: 'b' }],
        },
        {
          id: 'DUP001',
          category: 'self-test',
          description: 'Second',
          rationale: 'r',
          targetRule: 't',
          expectedStatus: 'KILLED',
          expectedLayers: [],
          patches: [{ file: 'src/time.ts', target: 'a', replacement: 'b' }],
        },
      ],
    };
    const manifestPath = join(tempDir, 'dup.json');
    await writeFile(manifestPath, JSON.stringify(dupManifest), 'utf8');
    await assert.rejects(
      runMutationSuite({ manifestPath }),
      MutationHarnessError,
    );
    await assert.rejects(
      runMutationSuite({ mutationId: 'DOES_NOT_EXIST' }),
      MutationHarnessError,
    );
    await assert.rejects(
      runMutationSuite({ mutationId: '../ESCAPE' }),
      MutationHarnessError,
    );

    const badCli = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'adversarial/mutation.ts', '--mutation', 'UNKNOWN'],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30000 },
    );
    assert.equal(badCli.status, 2);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test('mutation harness kills representative semantic mutants deterministically across invocations', async () => {
  const first = await runMutationSuite({
    mutationId: 'CMP001',
    statefulRuns: 40,
  });
  const second = await runMutationSuite({
    mutationId: 'CMP001',
    statefulRuns: 40,
  });
  assert.equal(first.killed, 1);
  assert.equal(first.survived, 0);
  assert.equal(first.errored, 0);
  assert.equal(first.results[0]?.status, 'KILLED');
  assert.deepEqual(first.results[0]?.killedBy, second.results[0]?.killedBy);
  assert.ok(first.results[0]!.killedBy.includes('conformance'));
  assert.ok(first.results[0]!.killedBy.includes('property'));
  assert.ok(first.results[0]!.killedBy.includes('regression'));
});

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  FINDING_CODES,
  FINDING_CODE_REGISTRY,
  REASON_CODES,
  REASON_CODE_REGISTRY,
  TRACE_CODE_REGISTRY,
  TRACE_ONLY_CODES,
} from '../src/codes.js';
import {
  ConformanceCorpusError,
  defaultCorpusDir,
  runConformance,
  type ConformanceReport,
} from '../src/conformance.js';
import type { ResolutionStatus } from '../src/model.js';

function cli(...args: string[]) {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'src/cli.ts', ...args],
    { encoding: 'utf8', timeout: 60000, maxBuffer: 8 * 1024 * 1024 },
  );
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.signal, null);
  return result;
}

test('V1 conformance corpus passes completely, deterministically, and covers all six statuses', async () => {
  const first = await runConformance();
  const second = await runConformance();
  assert.deepEqual(first, second);
  assert.equal(first.corpusVersion, '1.0');
  assert.equal(first.total, 29);
  assert.equal(first.passed, 29);
  assert.equal(first.failed, 0);
  assert.ok(first.results.every((item) => item.status === 'PASS'));

  // Verify deterministic sorted order by id
  const ids = first.results.map((r) => r.id);
  const sorted = [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  assert.deepEqual(ids, sorted);

  // Cover all six resolution statuses
  const statuses = new Set<ResolutionStatus>(
    first.results.map((r) => r.expectedStatus),
  );
  for (const status of [
    'YES',
    'NO',
    'PENDING',
    'REVIEW_REQUIRED',
    'UNDEFINED',
    'INVALID_SPEC',
  ] as const) {
    assert.ok(statuses.has(status), `Missing status coverage: ${status}`);
  }
});

test('single-case selection runs only the requested case', async () => {
  const report = await runConformance({ caseId: 'source-precedence' });
  assert.equal(report.total, 1);
  assert.equal(report.passed, 1);
  assert.equal(report.failed, 0);
  assert.equal(report.results[0]?.id, 'source-precedence');
  assert.equal(report.results[0]?.status, 'PASS');
});

test('code registries stay complete and unique without duplicates', () => {
  const reasonValues = Object.values(REASON_CODES);
  assert.equal(
    new Set(REASON_CODE_REGISTRY.map((d) => d.code)).size,
    reasonValues.length,
  );
  for (const code of reasonValues) {
    assert.ok(
      REASON_CODE_REGISTRY.some((d) => d.code === code),
      code,
    );
  }

  const traceValues = Object.values(TRACE_ONLY_CODES);
  assert.equal(
    new Set(TRACE_CODE_REGISTRY.map((d) => d.code)).size,
    traceValues.length,
  );
  for (const code of traceValues) {
    assert.ok(
      TRACE_CODE_REGISTRY.some((d) => d.code === code),
      code,
    );
  }

  const findingValues = Object.values(FINDING_CODES);
  assert.equal(
    new Set(FINDING_CODE_REGISTRY.map((d) => d.code)).size,
    findingValues.length,
  );
  for (const code of findingValues) {
    assert.ok(
      FINDING_CODE_REGISTRY.some((d) => d.code === code),
      code,
    );
  }
});

test('adversarial corpus tampering, malformed manifests, duplicates, traversal, and CRLF are handled safely', async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), 'claimlint-conformance-'));
  try {
    const corpusCopy = join(tempRoot, 'v1');
    await cp(defaultCorpusDir(), corpusCopy, { recursive: true });

    // 1. CRLF conversion on case files still passes with identical digests
    const spDir = join(corpusCopy, 'source-precedence');
    for (const name of [
      'claim.json',
      'evidence.json',
      'context.json',
      'expected.json',
    ]) {
      const content = await readFile(join(spDir, name), 'utf8');
      await writeFile(
        join(spDir, name),
        content.replaceAll('\n', '\r\n'),
        'utf8',
      );
    }
    const crlfRun = await runConformance({
      corpusDir: corpusCopy,
      caseId: 'source-precedence',
    });
    assert.equal(crlfRun.passed, 1);

    // 2. Modified expected output causes failure
    const expectedPath = join(spDir, 'expected.json');
    const originalExpected = await readFile(expectedPath, 'utf8');
    const badExpected = JSON.parse(originalExpected) as {
      resolution: { status: string };
    };
    badExpected.resolution.status = 'NO';
    await writeFile(expectedPath, JSON.stringify(badExpected), 'utf8');
    const expectedMismatch = await runConformance({
      corpusDir: corpusCopy,
      caseId: 'source-precedence',
    });
    assert.equal(expectedMismatch.failed, 1);
    assert.equal(expectedMismatch.results[0]?.status, 'FAIL');
    await writeFile(expectedPath, originalExpected, 'utf8');

    // 3. Modified input causes digest mismatch failure
    const contextPath = join(spDir, 'context.json');
    const originalContext = await readFile(contextPath, 'utf8');
    await writeFile(
      contextPath,
      JSON.stringify({ asOf: '2027-02-06T00:00:00Z' }),
      'utf8',
    );
    const inputTampered = await runConformance({
      corpusDir: corpusCopy,
      caseId: 'source-precedence',
    });
    assert.equal(inputTampered.failed, 1);
    assert.ok(
      inputTampered.results[0]?.failures.some((f) =>
        f.includes('digests.evaluationContext'),
      ),
    );
    await writeFile(contextPath, originalContext, 'utf8');

    // 4. Duplicate case IDs in manifest rejected
    const manifestPath = join(corpusCopy, 'manifest.json');
    const originalManifest = await readFile(manifestPath, 'utf8');
    const dupManifest = JSON.parse(originalManifest) as {
      corpusVersion: string;
      schemaVersion: string;
      cases: { id: string; category: string; path: string }[];
    };
    dupManifest.cases.push(dupManifest.cases[0]!);
    await writeFile(manifestPath, JSON.stringify(dupManifest), 'utf8');
    await assert.rejects(
      runConformance({ corpusDir: corpusCopy }),
      ConformanceCorpusError,
    );

    // 5. Path traversal in manifest rejected
    const traversalManifest = JSON.parse(originalManifest) as {
      corpusVersion: string;
      schemaVersion: string;
      cases: { id: string; category: string; path: string }[];
    };
    traversalManifest.cases[0]!.path = '../escape';
    await writeFile(manifestPath, JSON.stringify(traversalManifest), 'utf8');
    await assert.rejects(
      runConformance({ corpusDir: corpusCopy }),
      ConformanceCorpusError,
    );

    // 6. Malformed manifest rejected
    await writeFile(manifestPath, '{"bad":true}', 'utf8');
    await assert.rejects(
      runConformance({ corpusDir: corpusCopy }),
      ConformanceCorpusError,
    );

    // 7. Path traversal or unknown caseId rejected
    await writeFile(manifestPath, originalManifest, 'utf8');
    for (const badId of [
      '../source-precedence',
      'a/b',
      'a\\b',
      'unknown-case',
    ]) {
      await assert.rejects(
        runConformance({ corpusDir: corpusCopy, caseId: badId }),
        ConformanceCorpusError,
      );
    }
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('CLI conformance supports text, --json, --format json, --case, and strict flag errors', () => {
  const textRun = cli('conformance');
  assert.equal(textRun.status, 0, textRun.stderr);
  assert.match(textRun.stdout, /ClaimLint conformance v1/);
  assert.match(textRun.stdout, /PASS source-precedence/);
  assert.match(textRun.stdout, /29 passed/);
  assert.match(textRun.stdout, /0 failed/);

  const jsonShorthand = cli('conformance', '--json');
  assert.equal(jsonShorthand.status, 0);
  const parsed = JSON.parse(jsonShorthand.stdout) as ConformanceReport;
  assert.equal(parsed.passed, 29);
  assert.equal(parsed.failed, 0);

  const single = cli(
    'conformance',
    '--case',
    'source-precedence',
    '--format',
    'json',
  );
  assert.equal(single.status, 0);
  const singleParsed = JSON.parse(single.stdout) as ConformanceReport;
  assert.equal(singleParsed.total, 1);
  assert.equal(singleParsed.passed, 1);

  for (const badArgs of [
    ['conformance', '--case', 'does-not-exist', '--json'],
    ['conformance', '--case', '../evil', '--json'],
    ['conformance', '--json', '--format', 'text'],
    ['conformance', 'extra-arg', '--json'],
    ['validate', 'examples/hardened-demo.json', '--json'],
  ]) {
    const failed = cli(...badArgs);
    assert.equal(failed.status, 2, badArgs.join(' '));
  }
});

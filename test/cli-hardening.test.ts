import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import fc from 'fast-check';

let dir: string;
let caseCounter = 0;
const oldClaim = 'examples/impact/claim-v1.json';
const newClaim = 'examples/impact/claim-v2.json';
const validClaim = 'examples/hardened-demo.json';

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'claimlint-hardening-'));
});

after(async () => {
  await rm(dir, { recursive: true, force: true });
});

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

function parseJsonStdout(
  result: ReturnType<typeof cli>,
): Record<string, unknown> {
  assert.equal(result.stderr, '');
  return JSON.parse(result.stdout) as Record<string, unknown>;
}

async function writeCaseFile(name: string, content: string): Promise<string> {
  const filePath = join(
    dir,
    `${String(++caseCounter).padStart(3, '0')}-${name}.json`,
  );
  await writeFile(filePath, content, 'utf8');
  return filePath;
}

test('CLI rejects duplicate JSON object keys across literal, escaped, nested, surrogate, empty, and prototype keys', async () => {
  const base = await readFile(validClaim, 'utf8');
  const duplicatePayloads: Array<{ label: string; raw: string }> = [
    {
      label: 'literal-top-level',
      raw: base.replace(
        '"comparator": ">"',
        '"comparator": ">", "comparator": "<"',
      ),
    },
    {
      label: 'unicode-comparator-alias',
      raw: base.replace(
        '"comparator": ">"',
        '"comparator": ">", "\\u0063omparator": "<"',
      ),
    },
    {
      label: 'nested-object-duplicate',
      raw: '{"outer":{"inner":{"x":1,"y":2,"x":3}}}',
    },
    {
      label: 'array-of-objects-duplicate',
      raw: '{"items":[{"k":1},{"m":[1,{"dup":true,"ok":"[{}]","dup":false}]}]}',
    },
    {
      label: 'surrogate-pair-duplicate',
      raw: '{"\\uD83D\\uDE00":1,"😀":2}',
    },
    {
      label: 'empty-string-key-duplicate',
      raw: '{"":1,"nested":{"":true,"":false}}',
    },
    {
      label: 'whitespace-key-duplicate',
      raw: '{" a \\t ":1,"a":2," a \\t ":3}',
    },
    {
      label: 'prototype-name-duplicate',
      raw: '{"__proto__":1,"constructor":2,"__proto__":3}',
    },
  ];

  for (const item of duplicatePayloads) {
    const file = await writeCaseFile(item.label, item.raw);
    const result = cli('validate', file, '--format', 'json');
    assert.equal(result.status, 2, `${item.label} should exit 2`);
    const parsed = parseJsonStdout(result);
    assert.equal(parsed.status, 'INPUT_OR_TOOL_ERROR', item.label);
    assert.match(String(parsed.error), /Duplicate JSON object key/, item.label);
  }
});

test('CLI handles tricky escaped strings, distinct Unicode keys, long strings, and large whitespace without false rejections', async () => {
  const validClaimText = await readFile(validClaim, 'utf8');
  const paddedValid = `${' \n\t '.repeat(50000)}${validClaimText}${' \r\n\t'.repeat(50000)}`;
  const paddedFile = await writeCaseFile('large-whitespace-valid', paddedValid);
  const paddedResult = cli('validate', paddedFile, '--format', 'json');
  assert.equal(paddedResult.status, 0);
  assert.equal(parseJsonStdout(paddedResult).status, 'VALID_SPEC');

  const trickyValidPayloads: Array<{ label: string; raw: string }> = [
    {
      label: 'escaped-quotes-and-backslashes',
      raw: JSON.stringify({
        escaped: 'quote " { } [ ] " trail\\\\',
        braces600: '{'.repeat(600) + '['.repeat(600) + ']}'.repeat(600),
      }),
    },
    {
      label: 'braces-inside-escaped-strings-raw',
      raw: String.raw`{"a":"\"{}[{\\\"","b":"\\","nested":{"arr":["{","}","\"\\"]}}`,
    },
    {
      label: 'distinct-unicode-and-surrogate-values',
      raw: '{"\\u0041":1,"\\u0061":"\\u007b\\u007d","":"empty"," a ":"ws","\\uD83D\\uDE00":"smile","__proto__":1,"constructor":2}',
    },
    {
      label: 'very-long-string',
      raw: JSON.stringify({
        payload: 'x'.repeat(100000),
        trailing: { ok: true },
      }),
    },
  ];

  for (const item of trickyValidPayloads) {
    const file = await writeCaseFile(item.label, item.raw);
    const result = cli('validate', file, '--format', 'json');
    assert.equal(
      result.status,
      2,
      `${item.label} is not a ClaimSpec so validate exits 2`,
    );
    const parsed = parseJsonStdout(result);
    assert.equal(parsed.status, 'INVALID_SPEC', item.label);
  }
});

test('CLI enforces exact 512-level JSON nesting depth across objects, arrays, and mixed containers', async () => {
  const depthCases: Array<{
    label: string;
    raw: string;
    expectedStatus: 'INVALID_SPEC' | 'INPUT_OR_TOOL_ERROR';
  }> = [
    {
      label: 'objects-exact-512',
      raw: `${'{"a":'.repeat(512)}1${'}'.repeat(512)}`,
      expectedStatus: 'INVALID_SPEC',
    },
    {
      label: 'objects-over-513',
      raw: `${'{"a":'.repeat(513)}1${'}'.repeat(513)}`,
      expectedStatus: 'INPUT_OR_TOOL_ERROR',
    },
    {
      label: 'arrays-exact-512',
      raw: `${'['.repeat(512)}1${']'.repeat(512)}`,
      expectedStatus: 'INVALID_SPEC',
    },
    {
      label: 'arrays-over-513',
      raw: `${'['.repeat(513)}1${']'.repeat(513)}`,
      expectedStatus: 'INPUT_OR_TOOL_ERROR',
    },
    {
      label: 'mixed-exact-512',
      raw: `${'{"a":['.repeat(256)}1${']}'.repeat(256)}`,
      expectedStatus: 'INVALID_SPEC',
    },
    {
      label: 'mixed-over-513',
      raw: `${'{"a":['.repeat(256)}{"a":1${']}'.repeat(256)}`.replace(
        '{"a":1',
        '{"a":1}',
      ),
      expectedStatus: 'INPUT_OR_TOOL_ERROR',
    },
  ];

  for (const item of depthCases) {
    const file = await writeCaseFile(item.label, item.raw);
    const result = cli('validate', file, '--format', 'json');
    assert.equal(result.status, 2, item.label);
    const parsed = parseJsonStdout(result);
    assert.equal(parsed.status, item.expectedStatus, item.label);
    if (item.expectedStatus === 'INPUT_OR_TOOL_ERROR') {
      assert.match(String(parsed.error), /512-level limit/, item.label);
    }
  }
});

test('CLI bounded property check preserves Invariants A-F across random nested escaped JSON and injected duplicates', async () => {
  const trickyKeys = fc.constantFrom(
    'a',
    'b',
    '',
    ' a ',
    'k"q',
    'k\\s',
    '{braces}',
    '😀',
    'alpha',
    'beta',
  );
  const trickyValue = fc.oneof(
    fc.integer({ min: -100, max: 100 }),
    fc.boolean(),
    fc.constant(null),
    fc.constantFrom(
      'plain',
      'quote"inside',
      'slash\\\\end',
      '{{{{[[[[}}}}]]]]',
      '\uD83D\uDE00\t\n',
    ),
  );
  const nestedJson = fc.letrec((tie) => ({
    node: fc.oneof(
      { depthSize: 'small', withCrossShrink: true },
      trickyValue,
      fc.array(tie('node'), { maxLength: 4 }),
      fc.dictionary(trickyKeys, tie('node'), { maxKeys: 4 }),
    ),
  })).node;

  const samples = fc.sample(
    fc.array(nestedJson, { minLength: 5, maxLength: 15 }),
    {
      seed: 20261201,
      numRuns: 6,
    },
  );

  for (let idx = 0; idx < samples.length; idx++) {
    const validRaw = JSON.stringify({ batch: samples[idx] });
    const validFile = await writeCaseFile(`prop-valid-${idx}`, validRaw);
    const validResult = cli('validate', validFile, '--format', 'json');
    assert.equal(validResult.status, 2);
    assert.equal(parseJsonStdout(validResult).status, 'INVALID_SPEC');

    const dupRaw = `{"batch":${JSON.stringify(samples[idx])},"extra":{"\\u006b":1,"k":2}}`;
    const dupFile = await writeCaseFile(`prop-dup-${idx}`, dupRaw);
    const dupResult = cli('validate', dupFile, '--format', 'json');
    assert.equal(dupResult.status, 2);
    const parsedDup = parseJsonStdout(dupResult);
    assert.equal(parsedDup.status, 'INPUT_OR_TOOL_ERROR');
    assert.match(String(parsedDup.error), /Duplicate JSON object key/);
  }
});

test('CLI rejects malformed escapes, truncated JSON, directories, FIFOs, and missing/unreadable files cleanly in JSON mode', async () => {
  const errorCases: Array<{
    label: string;
    raw: string;
    expectedStatus: 'INPUT_OR_TOOL_ERROR' | 'INVALID_SPEC';
  }> = [
    {
      label: 'bad-escape-q',
      raw: '{"a":"\\q"}',
      expectedStatus: 'INPUT_OR_TOOL_ERROR',
    },
    {
      label: 'bad-unicode-escape',
      raw: '{"a":"\\u12"}',
      expectedStatus: 'INPUT_OR_TOOL_ERROR',
    },
    {
      label: 'truncated-string',
      raw: '{"a":"unclosed',
      expectedStatus: 'INPUT_OR_TOOL_ERROR',
    },
    {
      label: 'truncated-backslash',
      raw: '{"a":"\\\\',
      expectedStatus: 'INPUT_OR_TOOL_ERROR',
    },
    {
      label: 'invalid-schema-empty',
      raw: '{}',
      expectedStatus: 'INVALID_SPEC',
    },
  ];

  for (const item of errorCases) {
    const file = await writeCaseFile(item.label, item.raw);
    const result = cli('validate', file, '--format', 'json');
    assert.equal(result.status, 2, item.label);
    const parsed = parseJsonStdout(result);
    assert.equal(parsed.status, item.expectedStatus, item.label);
  }

  const subdir = join(dir, 'subdir');
  await mkdir(subdir);
  for (const target of [subdir, join(dir, 'does-not-exist.json')]) {
    const result = cli('validate', target, '--format', 'json');
    assert.equal(result.status, 2);
    assert.equal(parseJsonStdout(result).status, 'INPUT_OR_TOOL_ERROR');
  }

  if (process.platform !== 'win32') {
    const fifoPath = join(dir, 'test.fifo');
    const mk = spawnSync('mkfifo', [fifoPath], { encoding: 'utf8' });
    if (mk.status === 0) {
      const fifoResult = cli('validate', fifoPath, '--format', 'json');
      assert.equal(fifoResult.status, 2);
      const parsedFifo = parseJsonStdout(fifoResult);
      assert.equal(parsedFifo.status, 'INPUT_OR_TOOL_ERROR');
      assert.match(String(parsedFifo.error), /Expected a regular file/);
    }

    const noPermFile = await writeCaseFile('no-perm', '{}');
    await chmod(noPermFile, 0o000);
    try {
      const unreadable = cli('validate', noPermFile, '--format', 'json');
      if (process.getuid && process.getuid() !== 0) {
        assert.equal(unreadable.status, 2);
        assert.equal(parseJsonStdout(unreadable).status, 'INPUT_OR_TOOL_ERROR');
      }
    } finally {
      await chmod(noPermFile, 0o644);
    }
  }
});

test('CLI --witness-out writes atomically and rejects empty, symlink, directory, and missing-parent targets', async () => {
  const witnessTarget = join(dir, 'witness.json');
  const firstRun = cli(
    'impact',
    oldClaim,
    newClaim,
    '--runs',
    '40',
    '--witness-out',
    witnessTarget,
    '--format',
    'json',
  );
  assert.equal(firstRun.status, 1);
  assert.equal(firstRun.stderr, '');
  const written = JSON.parse(await readFile(witnessTarget, 'utf8')) as {
    formatVersion: string;
  };
  assert.equal(written.formatVersion, '1.0');

  const dirTarget = join(dir, 'witness-dir');
  await mkdir(dirTarget);
  for (const badOut of ['', dirTarget, join(dir, 'no-such-dir', 'w.json')]) {
    const bad = cli(
      'impact',
      oldClaim,
      newClaim,
      '--runs',
      '20',
      '--witness-out',
      badOut,
      '--format',
      'json',
    );
    assert.equal(bad.status, 2);
    assert.equal(parseJsonStdout(bad).status, 'INPUT_OR_TOOL_ERROR');
  }

  const symlinkRealTarget = join(dir, 'protected.txt');
  await writeFile(symlinkRealTarget, 'untouched\n', 'utf8');
  const symlinkPath = join(dir, 'witness-link.json');
  let symlinkCreated = false;
  try {
    await symlink(symlinkRealTarget, symlinkPath);
    symlinkCreated = true;
  } catch (error) {
    // Windows environments without Developer Mode / SeCreateSymbolicLinkPrivilege reject symlinks with EPERM.
    if (!(
      error !== null &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'EPERM'
    )) {
      throw error;
    }
  }
  if (symlinkCreated) {
    const badLink = cli(
      'impact',
      oldClaim,
      newClaim,
      '--runs',
      '20',
      '--witness-out',
      symlinkPath,
      '--format',
      'json',
    );
    assert.equal(badLink.status, 2);
    assert.match(String(parseJsonStdout(badLink).error), /symlink/);
    assert.equal(await readFile(symlinkRealTarget, 'utf8'), 'untouched\n');
  }
});

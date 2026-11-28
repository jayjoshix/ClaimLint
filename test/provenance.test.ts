import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cp,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { checkClaim } from '../src/check.js';
import { digestClaimSpec } from '../src/identity.js';
import type { ClaimSpecV1 } from '../src/model.js';
import {
  analyzeProvenanceCoverage,
  digestProvenanceManifest,
  parseJsonPointer,
  PROVENANCE_VERSION,
  resolveJsonPointer,
  resolveSafeLocalPath,
  validateProvenanceManifest,
  type ProvenanceManifestV1,
} from '../src/provenance.js';

function runCli(...args: string[]) {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'src/cli.ts', ...args],
    { encoding: 'utf8', timeout: 60000, maxBuffer: 8 * 1024 * 1024 },
  );
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.signal, null);
  return result;
}

function sha256Text(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

test('synthetic offline provenance example passes --strict verification and adversarial check', async () => {
  const claim = JSON.parse(
    await readFile('examples/provenance/synthetic-claim.json', 'utf8'),
  ) as ClaimSpecV1;
  const manifest = JSON.parse(
    await readFile('examples/provenance/synthetic-provenance.json', 'utf8'),
  ) as ProvenanceManifestV1;

  const result = validateProvenanceManifest(claim, manifest, {
    rootDir: process.cwd(),
  });
  assert.equal(result.provenanceVersion, PROVENANCE_VERSION);
  assert.equal(result.valid, true);
  assert.equal(result.strictValid, true);
  assert.equal(result.claimStatus, 'VALID_SPEC');
  assert.equal(result.claimSpecDigest, digestClaimSpec(claim));
  assert.deepEqual(result.issues, []);
  assert.ok(result.coverage);
  assert.deepEqual(result.coverage.unboundFields, []);
  assert.equal(result.coverage.unsupportedRuleCount, 1);
  assert.equal(result.documentChecks[0]?.status, 'VERIFIED');

  const check = checkClaim(claim, { runs: 40, seed: 18472941 });
  assert.equal(check.verdict, 'NO_COUNTEREXAMPLE_FOUND');

  const cliStrict = runCli(
    'provenance',
    'verify',
    'examples/provenance/synthetic-claim.json',
    'examples/provenance/synthetic-provenance.json',
    '--strict',
    '--format',
    'json',
  );
  assert.equal(cliStrict.status, 0);
  const parsed = JSON.parse(cliStrict.stdout) as {
    strict: boolean;
    passed: boolean;
    strictValid: boolean;
  };
  assert.equal(parsed.strict, true);
  assert.equal(parsed.passed, true);
  assert.equal(parsed.strictValid, true);
});

test('ProphetX draft provenance fails without --allow-draft, passes audit with --allow-draft, and fails --strict', async () => {
  const draft = JSON.parse(
    await readFile(
      'examples/real/prophetx-gemini-nov2026-100m/claim.draft.json',
      'utf8',
    ),
  ) as unknown;
  const manifest = JSON.parse(
    await readFile(
      'examples/real/prophetx-gemini-nov2026-100m/provenance.manifest.json',
      'utf8',
    ),
  ) as ProvenanceManifestV1;

  const withoutDraft = validateProvenanceManifest(draft, manifest);
  assert.equal(withoutDraft.valid, false);
  assert.equal(withoutDraft.strictValid, false);
  assert.equal(withoutDraft.claimStatus, 'INVALID_SPEC');

  const withDraft = validateProvenanceManifest(draft, manifest, {
    allowDraft: true,
  });
  assert.equal(withDraft.valid, true);
  assert.equal(withDraft.strictValid, false);
  assert.equal(withDraft.claimStatus, 'DRAFT_SPEC');
  assert.ok(
    withDraft.documentChecks.every((doc) => doc.status === 'REFERENCED_ONLY'),
  );
  assert.ok(withDraft.coverage);
  assert.ok(
    withDraft.coverage.unboundFields.includes('/timing/observationStart'),
  );
  assert.ok(
    withDraft.coverage.unboundFields.includes(
      '/reference/reportingPeriod/start',
    ),
  );
  assert.equal(withDraft.coverage.unsupportedRuleCount, 10);

  const cliRejectNoDraft = runCli(
    'provenance',
    'verify',
    'examples/real/prophetx-gemini-nov2026-100m/claim.draft.json',
    'examples/real/prophetx-gemini-nov2026-100m/provenance.manifest.json',
  );
  assert.equal(cliRejectNoDraft.status, 1);

  const cliDraftOk = runCli(
    'provenance',
    'verify',
    'examples/real/prophetx-gemini-nov2026-100m/claim.draft.json',
    'examples/real/prophetx-gemini-nov2026-100m/provenance.manifest.json',
    '--allow-draft',
    '--format',
    'json',
  );
  assert.equal(cliDraftOk.status, 0);

  const cliStrictFail = runCli(
    'provenance',
    'verify',
    'examples/real/prophetx-gemini-nov2026-100m/claim.draft.json',
    'examples/real/prophetx-gemini-nov2026-100m/provenance.manifest.json',
    '--allow-draft',
    '--strict',
  );
  assert.equal(cliStrictFail.status, 1);
});

test('canonical manifest digest is permutation-invariant across documents, bindings, and unsupportedRules', async () => {
  const manifest = JSON.parse(
    await readFile('examples/provenance/synthetic-provenance.json', 'utf8'),
  ) as ProvenanceManifestV1;
  const baselineDigest = digestProvenanceManifest(manifest);
  const reordered: ProvenanceManifestV1 = {
    ...manifest,
    bindings: [...manifest.bindings].reverse(),
    documents: [...manifest.documents].reverse(),
    ...(manifest.unsupportedRules
      ? { unsupportedRules: [...manifest.unsupportedRules].reverse() }
      : {}),
  };
  assert.equal(digestProvenanceManifest(reordered), baselineDigest);

  const strippedUnsupported: ProvenanceManifestV1 = { ...manifest };
  delete strippedUnsupported.unsupportedRules;
  const emptyUnsupported: ProvenanceManifestV1 = {
    ...strippedUnsupported,
    unsupportedRules: [],
  };
  assert.equal(
    digestProvenanceManifest(strippedUnsupported),
    digestProvenanceManifest(emptyUnsupported),
  );
});

test('RFC 6901 JSON Pointer resolver enforces escapes, bounds, and prototype safety', () => {
  const doc = {
    '': 'blank-key',
    '0': 'literal-zero',
    'a/b': { 'c~d': 'ok' },
    arr: ['zero', 'one'],
  };
  assert.deepEqual(parseJsonPointer('/a~1b/c~0d'), ['a/b', 'c~d']);
  assert.deepEqual(resolveJsonPointer(doc, '/'), {
    found: true,
    value: 'blank-key',
  });
  assert.deepEqual(resolveJsonPointer(doc, '/0'), {
    found: true,
    value: 'literal-zero',
  });
  assert.deepEqual(resolveJsonPointer(doc, '/a~1b/c~0d'), {
    found: true,
    value: 'ok',
  });
  assert.deepEqual(resolveJsonPointer(doc, '/arr/1'), {
    found: true,
    value: 'one',
  });
  assert.equal(resolveJsonPointer(doc, '/arr/01').found, false);
  assert.equal(resolveJsonPointer(doc, '/arr/-').found, false);
  assert.equal(resolveJsonPointer(doc, '/arr/5').found, false);
  assert.equal(resolveJsonPointer(doc, '/arr/9999999999999999').found, false);
  assert.equal(resolveJsonPointer(doc, '/a~2b').found, false);
  assert.equal(resolveJsonPointer(doc, '/__proto__/polluted').found, false);
  assert.equal(resolveJsonPointer(doc, '/constructor').found, false);
  assert.equal(resolveJsonPointer(doc, '/prototype').found, false);
  assert.equal(resolveJsonPointer(doc, 'missing-slash').found, false);
});

test('content-verified integrity, path traversal, symlinks, and adversarial manifest mutations fail closed', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'claimlint-prov-'));
  const outsideDir = await mkdtemp(path.join(tmpdir(), 'claimlint-outside-'));
  try {
    await cp(
      'examples/provenance/synthetic-claim.json',
      path.join(dir, 'claim.json'),
    );
    await cp(
      'examples/provenance/synthetic-rulebook.md',
      path.join(dir, 'rulebook.md'),
    );
    await writeFile(path.join(outsideDir, 'secret.txt'), 'secret\n', 'utf8');

    const claim = JSON.parse(
      await readFile(path.join(dir, 'claim.json'), 'utf8'),
    ) as ClaimSpecV1;
    const baseManifest = JSON.parse(
      await readFile('examples/provenance/synthetic-provenance.json', 'utf8'),
    ) as ProvenanceManifestV1;

    const validLocalManifest: ProvenanceManifestV1 = {
      ...baseManifest,
      documents: [
        {
          ...baseManifest.documents[0]!,
          localPath: 'rulebook.md',
        },
      ],
    };
    assert.equal(
      validateProvenanceManifest(claim, validLocalManifest, { rootDir: dir })
        .strictValid,
      true,
    );

    // 1. Tampered local rulebook content bytes
    await writeFile(
      path.join(dir, 'rulebook.md'),
      'modified rulebook\n',
      'utf8',
    );
    const tamperedBytes = validateProvenanceManifest(
      claim,
      validLocalManifest,
      {
        rootDir: dir,
      },
    );
    assert.equal(tamperedBytes.valid, false);
    assert.ok(tamperedBytes.issues.some((issue) => issue.code === 'PROV010'));
    await cp(
      'examples/provenance/synthetic-rulebook.md',
      path.join(dir, 'rulebook.md'),
    );

    // 2. Claim modification invalidates claimSpecDigest
    const modifiedClaim: ClaimSpecV1 = {
      ...claim,
      condition: { ...claim.condition, strike: '451' },
    };
    const digestMismatch = validateProvenanceManifest(
      modifiedClaim,
      validLocalManifest,
      { rootDir: dir },
    );
    assert.equal(digestMismatch.valid, false);
    assert.ok(digestMismatch.issues.some((issue) => issue.code === 'PROV003'));

    // 3. Traversal and escaping localPath
    for (const badPath of [
      '../secret.txt',
      'sub\\rulebook.md',
      '/etc/passwd',
      'C:\\Windows\\win.ini',
      'https://example.invalid/doc.pdf',
      './rulebook.md',
    ]) {
      const check = resolveSafeLocalPath(dir, badPath);
      assert.equal(check.ok, false, `Expected failure for ${badPath}`);
    }

    // 4. Symlink rejection
    try {
      await symlink(
        path.join(outsideDir, 'secret.txt'),
        path.join(dir, 'escape-link.txt'),
      );
      const symlinkManifest: ProvenanceManifestV1 = {
        ...validLocalManifest,
        documents: [
          {
            ...validLocalManifest.documents[0]!,
            localPath: 'escape-link.txt',
            contentDigest: sha256Text('secret\n'),
          },
        ],
      };
      const symlinkCheck = validateProvenanceManifest(claim, symlinkManifest, {
        rootDir: dir,
      });
      assert.equal(symlinkCheck.valid, false);
      assert.ok(symlinkCheck.issues.some((issue) => issue.code === 'PROV007'));
    } catch {
      // Symlink creation on unprivileged Windows may return EPERM; path-safety test still exercises direct traversal.
    }

    // 5. referenced document illegally specifying localPath or contentDigest
    const fakeVerifiedRef = {
      ...validLocalManifest,
      documents: [
        {
          id: 'meridian-rulebook',
          title: 'Fake',
          publisher: 'Test',
          documentType: 'rulebook',
          verificationMode: 'referenced',
          sourceUri: 'https://example.invalid/doc',
          localPath: 'rulebook.md',
          contentDigest: validLocalManifest.documents[0]!.contentDigest,
        },
      ],
    };
    assert.equal(
      validateProvenanceManifest(claim, fakeVerifiedRef, { rootDir: dir })
        .valid,
      false,
    );

    // 6. Nonexistent ClaimSpec field pointer & unknown documentId
    const badPointer: ProvenanceManifestV1 = {
      ...validLocalManifest,
      bindings: [
        {
          claimPath: '/condition/nonexistentField',
          documentId: 'meridian-rulebook',
          locator: { section: 'S1' },
          derivation: 'DIRECT',
        },
      ],
    };
    const badPointerRes = validateProvenanceManifest(claim, badPointer, {
      rootDir: dir,
    });
    assert.equal(badPointerRes.valid, false);
    assert.ok(badPointerRes.issues.some((issue) => issue.code === 'PROV012'));

    const badDocRef: ProvenanceManifestV1 = {
      ...validLocalManifest,
      bindings: [
        {
          claimPath: '/id',
          documentId: 'unknown-doc',
          locator: { section: 'S1' },
          derivation: 'DIRECT',
        },
      ],
    };
    const badDocRes = validateProvenanceManifest(claim, badDocRef, {
      rootDir: dir,
    });
    assert.equal(badDocRes.valid, false);
    assert.ok(badDocRes.issues.some((issue) => issue.code === 'PROV011'));

    // 7. POLICY_INTERPRETATION without interpretationNote & empty locator
    const missingInterpNote = {
      ...validLocalManifest,
      bindings: [
        {
          claimPath: '/id',
          documentId: 'meridian-rulebook',
          locator: { section: 'S1' },
          derivation: 'POLICY_INTERPRETATION',
        },
      ],
    };
    assert.equal(
      validateProvenanceManifest(claim, missingInterpNote, { rootDir: dir })
        .valid,
      false,
    );

    const emptyLocator = {
      ...validLocalManifest,
      bindings: [
        {
          claimPath: '/id',
          documentId: 'meridian-rulebook',
          locator: {},
          derivation: 'DIRECT',
        },
      ],
    };
    assert.equal(
      validateProvenanceManifest(claim, emptyLocator, { rootDir: dir }).valid,
      false,
    );

    // 8. Incomplete binding coverage & coarse parent container bindings fail strict mode
    const partialManifest: ProvenanceManifestV1 = {
      ...validLocalManifest,
      bindings: validLocalManifest.bindings.slice(0, 5),
    };
    const partialRes = validateProvenanceManifest(claim, partialManifest, {
      rootDir: dir,
    });
    assert.equal(partialRes.valid, true);
    assert.equal(partialRes.strictValid, false);
    assert.ok(partialRes.coverage);
    assert.ok(partialRes.coverage.unboundFields.length > 0);
    const coverage = analyzeProvenanceCoverage(claim, partialManifest);
    assert.equal(coverage.boundFields.length, 5);

    const coarseParentManifest: ProvenanceManifestV1 = {
      ...validLocalManifest,
      bindings: [
        ...validLocalManifest.bindings.filter(
          (binding) =>
            !binding.claimPath.startsWith('/policies/') &&
            !binding.claimPath.startsWith('/sources/0/'),
        ),
        {
          claimPath: '/policies',
          documentId: 'meridian-rulebook',
          locator: { section: 'Section 5' },
          derivation: 'DIRECT',
        },
        {
          claimPath: '/sources/0',
          documentId: 'meridian-rulebook',
          locator: { section: 'Section 3' },
          derivation: 'DIRECT',
        },
      ],
    };
    const coarseRes = validateProvenanceManifest(claim, coarseParentManifest, {
      rootDir: dir,
    });
    assert.equal(coarseRes.valid, true);
    assert.equal(coarseRes.strictValid, false);
    assert.ok(
      coarseRes.coverage?.unboundFields.includes('/policies/missingData'),
    );
    assert.ok(coarseRes.coverage?.unboundFields.includes('/sources/0/id'));

    // 9. Conflicting derivation on same (claimPath, documentId, locator) fails PROV013
    const conflictingDeriv: ProvenanceManifestV1 = {
      ...validLocalManifest,
      bindings: [
        ...validLocalManifest.bindings,
        {
          ...validLocalManifest.bindings[1]!,
          derivation: 'NORMALIZED',
        },
      ],
    };
    const conflictingDerivRes = validateProvenanceManifest(
      claim,
      conflictingDeriv,
      { rootDir: dir },
    );
    assert.equal(conflictingDerivRes.valid, false);
    assert.ok(
      conflictingDerivRes.issues.some((issue) => issue.code === 'PROV013'),
    );

    // 10. Raw bytes (CRLF, UTF-8 BOM, non-UTF-8 binary) and Windows trailing-dot/space paths
    for (const rawCase of [
      Buffer.from([0x00, 0xfe, 0xff, 0x80, 0x0d, 0x0a]),
      Buffer.from('\uFEFFbom\r\n', 'utf8'),
    ]) {
      const binDigest = createHash('sha256').update(rawCase).digest('hex');
      await writeFile(path.join(dir, 'raw.bin'), rawCase);
      const binManifest: ProvenanceManifestV1 = {
        ...validLocalManifest,
        documents: [
          {
            ...validLocalManifest.documents[0]!,
            localPath: 'raw.bin',
            contentDigest: binDigest,
          },
        ],
      };
      assert.equal(
        validateProvenanceManifest(claim, binManifest, { rootDir: dir }).valid,
        true,
      );
      await writeFile(
        path.join(dir, 'raw.bin'),
        Buffer.concat([rawCase, Buffer.from('\n')]),
      );
      assert.equal(
        validateProvenanceManifest(claim, binManifest, { rootDir: dir }).valid,
        false,
      );
    }

    for (const oddPath of ['rulebook.md ', 'rulebook.md.', 'sub\n/doc.md']) {
      assert.equal(resolveSafeLocalPath(dir, oddPath).ok, false);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(outsideDir, { recursive: true, force: true });
  }
});

test('provenance verify CLI supports --help and returns exit code 2 on malformed invocations/JSON', async () => {
  const helpRes = runCli('provenance', 'verify', '--help');
  assert.equal(helpRes.status, 0);
  assert.match(helpRes.stdout, /claimlint provenance verify/);

  const wrongArgs = runCli('provenance', 'verify', 'only-one.json');
  assert.equal(wrongArgs.status, 2);

  const missingRoot = runCli(
    'provenance',
    'verify',
    'examples/provenance/synthetic-claim.json',
    'examples/provenance/synthetic-provenance.json',
    '--root',
    'nonexistent-root-directory-xyz',
  );
  assert.equal(missingRoot.status, 2);

  const badDir = await mkdtemp(path.join(tmpdir(), 'claimlint-badjson-'));
  try {
    const brokenJson = path.join(badDir, 'broken.json');
    await writeFile(brokenJson, '{ invalid json', 'utf8');
    const badJsonCli = runCli(
      'provenance',
      'verify',
      brokenJson,
      'examples/provenance/synthetic-provenance.json',
    );
    assert.equal(badJsonCli.status, 2);
  } finally {
    await rm(badDir, { recursive: true, force: true });
  }
});

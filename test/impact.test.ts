import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { verifyImpactCorpusWithPython } from '../adversarial/impact-reference.js';
import { runMarketSpecImpactDemo } from '../interop/marketspec/impact-demo.js';
import { canonicalJson, digest } from '../src/canonical.js';
import {
  canonicalResolutionResult,
  digestClaimSpec,
  type SemanticResolution,
} from '../src/identity.js';
import {
  analyzeImpact,
  buildComparisonUniverse,
  classifyImpact,
  digestSemanticProjection,
  hasGenericIntegrityDefect,
  IMPACT_FORMAT_VERSION,
  replayImpactWitness,
  shrinkWitnessHistory,
  type SharedHistory,
} from '../src/impact.js';
import type { ClaimSpecV1 } from '../src/model.js';
import type { ProvenanceManifestV1 } from '../src/provenance.js';
import { resolve } from '../src/resolver.js';
import { compareTime } from '../src/time.js';

const BASE_CLAIM = JSON.parse(
  readFileSync('examples/impact/claim-v1.json', 'utf8'),
) as ClaimSpecV1;

const AMENDED_CLAIM = JSON.parse(
  readFileSync('examples/impact/claim-v2.json', 'utf8'),
) as ClaimSpecV1;

const BASE_PROVENANCE = JSON.parse(
  readFileSync('examples/impact/provenance-v1.json', 'utf8'),
) as ProvenanceManifestV1;

const AMENDED_PROVENANCE = JSON.parse(
  readFileSync('examples/impact/provenance-v2.json', 'utf8'),
) as ProvenanceManifestV1;

function cloneClaim(mutate?: (draft: ClaimSpecV1) => void): ClaimSpecV1 {
  const copy = structuredClone(BASE_CLAIM);
  if (mutate) mutate(copy);
  return copy;
}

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

test('identifies distinguishing witnesses across all core V1 semantic rule change classes', () => {
  const cases: Array<{
    name: string;
    makeOld?: (c: ClaimSpecV1) => void;
    makeNew: (c: ClaimSpecV1) => void;
    expectedClass: string;
    stateful?: boolean;
  }> = [
    {
      name: 'comparator (> to >=)',
      makeNew: (c) => {
        c.condition.comparator = '>=';
      },
      expectedClass: 'OUTCOME_FLIP',
    },
    {
      name: 'strike (100 to 105)',
      makeNew: (c) => {
        c.condition.strike = '105';
      },
      expectedClass: 'OUTCOME_FLIP',
    },
    {
      name: 'rounding mode (halfUp to halfEven)',
      makeNew: (c) => {
        c.policies.rounding = { decimalPlaces: 1, mode: 'halfEven' };
      },
      expectedClass: 'OUTCOME_FLIP',
    },
    {
      name: 'reference unit change (USD_million to USD_billion)',
      makeNew: (c) => {
        c.reference.unit = 'USD_billion';
      },
      expectedClass: 'OUTCOME_FLIP',
    },
    {
      name: 'unit conversion policy change (convertUSD to exact)',
      makeNew: (c) => {
        c.policies.units = 'exact';
      },
      expectedClass: 'TERMINALITY_CHANGE',
    },
    {
      name: 'publication deadline shift under strict reject policy',
      makeOld: (c) => {
        c.policies.latePublication = 'reject';
      },
      makeNew: (c) => {
        c.policies.latePublication = 'reject';
        c.timing.publicationDeadline = '2027-05-05T00:00:00Z';
      },
      expectedClass: 'FINALITY_CHANGE',
    },
    {
      name: 'determination timing shift',
      makeNew: (c) => {
        c.timing.determinationAt = '2027-05-12T00:00:00Z';
      },
      expectedClass: 'FINALITY_CHANGE',
    },
    {
      name: 'settlement timing shift',
      makeNew: (c) => {
        c.timing.settlementAt = '2027-05-20T00:00:00Z';
      },
      expectedClass: 'TERMINALITY_CHANGE',
    },
    {
      name: 'corrections finality change (latestUntilSettlement to freezeAtDetermination)',
      makeNew: (c) => {
        c.policies.corrections = 'freezeAtDetermination';
      },
      expectedClass: 'FINALITY_CHANGE',
      stateful: true,
    },
    {
      name: 'source priority flip',
      makeNew: (c) => {
        c.sources[0]!.priority = 2;
        c.sources[1]!.priority = 1;
      },
      expectedClass: 'AUTHORITY_CHANGE',
    },
    {
      name: 'additional source membership change (tertiary-feed)',
      makeNew: (c) => {
        c.sources.push({
          id: 'tertiary-feed',
          name: 'Tertiary Feed',
          priority: 4,
        });
      },
      expectedClass: 'AUTHORITY_CHANGE',
    },
    {
      name: 'source removal (secondary-feed)',
      makeNew: (c) => {
        c.sources = c.sources.filter((s) => s.id !== 'secondary-feed');
      },
      expectedClass: 'AUTHORITY_CHANGE',
    },
    {
      name: 'source replacement fallback change',
      makeNew: (c) => {
        c.policies.sourceReplacement = 'review';
      },
      expectedClass: 'REVIEW_ROUTING_CHANGE',
    },
    {
      name: 'source conflict policy change',
      makeNew: (c) => {
        c.policies.sourceConflict = 'review';
      },
      expectedClass: 'REVIEW_ROUTING_CHANGE',
    },
    {
      name: 'missingData policy omitted',
      makeNew: (c) => {
        delete c.policies.missingData;
      },
      expectedClass: 'STATUS_CHANGE',
    },
    {
      name: 'provisional policy change',
      makeNew: (c) => {
        c.policies.provisional = 'accept';
      },
      expectedClass: 'TERMINALITY_CHANGE',
    },
    {
      name: 'dispute routing processId change',
      makeNew: (c) => {
        c.policies.dispute = {
          processId: 'meridian-arb-v2',
          description: 'Updated arbitration panel.',
        };
      },
      expectedClass: 'REVIEW_ROUTING_CHANGE',
    },
    {
      name: 'payout amount change',
      makeNew: (c) => {
        c.payout.yes = '0.8';
      },
      expectedClass: 'PAYOUT_CHANGE',
    },
  ];

  for (const item of cases) {
    const oldSpec = cloneClaim(item.makeOld);
    const newSpec = cloneClaim(item.makeNew);
    const report = analyzeImpact(oldSpec, newSpec, {
      runs: 150,
      stateful: Boolean(item.stateful),
      statefulRuns: item.stateful ? 40 : 0,
    });
    assert.equal(
      report.status,
      'DIFFERENCE_FOUND',
      `${item.name}: expected DIFFERENCE_FOUND, got ${report.status}`,
    );
    assert.ok(report.witness, `${item.name}: missing witness`);
    assert.ok(
      report.witness.impactClasses.includes(
        item.expectedClass as (typeof report.witness.impactClasses)[number],
      ),
      `${item.name}: expected ${item.expectedClass} in ${JSON.stringify(report.witness.impactClasses)}`,
    );
    assert.equal(report.witness.referenceVerification.verified, false);
    assert.equal(report.witness.referenceVerification.mode, 'typescript-only');
    const replay = replayImpactWitness(report.witness, oldSpec, newSpec);
    assert.equal(
      replay.status,
      'REPLAY_CONFIRMED',
      `${item.name}: replay failed (${replay.failures.join('; ')})`,
    );
  }
});

test('produces canonical minimal witnesses for canonical amendment archetypes', () => {
  // 1. Comparator boundary tie: witness observation equals strike
  {
    const newSpec = cloneClaim((c) => {
      c.condition.comparator = '>=';
    });
    const res = analyzeImpact(BASE_CLAIM, newSpec, { runs: 100 });
    assert.equal(res.status, 'DIFFERENCE_FOUND');
    assert.equal(res.witness?.history.evidence.observations.length, 1);
    assert.equal(res.witness?.history.evidence.observations[0]?.value, '100');
  }

  // 2. Missing-data change: empty evidence witness (0 observations, 0 events)
  {
    const newSpec = cloneClaim((c) => {
      delete c.policies.missingData;
    });
    const res = analyzeImpact(BASE_CLAIM, newSpec, { runs: 100 });
    assert.equal(res.status, 'DIFFERENCE_FOUND');
    assert.equal(res.witness?.history.evidence.observations.length, 0);
    assert.equal(res.witness?.history.evidence.events.length, 0);
  }

  // 3. Corrections change: revision chain witness under latestUntilSettlement -> review,
  // and minimal 1-obs witness with consistent command log under freezeAtDetermination
  {
    const reviewSpec = cloneClaim((c) => {
      c.policies.corrections = 'review';
    });
    const reviewRes = analyzeImpact(BASE_CLAIM, reviewSpec, {
      runs: 100,
      stateful: true,
      statefulRuns: 40,
    });
    assert.equal(reviewRes.status, 'DIFFERENCE_FOUND');
    assert.ok(
      reviewRes.witness?.history.evidence.observations.some(
        (o) => o.revises !== undefined,
      ),
    );
    assert.ok(
      (reviewRes.witness?.shrink.shrunkObservations ?? 99) <=
        (reviewRes.witness?.shrink.initialObservations ?? 0),
    );

    const freezeSpec = cloneClaim((c) => {
      c.policies.corrections = 'freezeAtDetermination';
    });
    const freezeRes = analyzeImpact(BASE_CLAIM, freezeSpec, {
      runs: 100,
      stateful: true,
      statefulRuns: 40,
    });
    assert.equal(freezeRes.status, 'DIFFERENCE_FOUND');
    const obsIds = new Set(
      freezeRes.witness?.history.evidence.observations.map((o) => o.id) ?? [],
    );
    for (const cmd of freezeRes.witness?.history.commands ?? []) {
      if (cmd.observationId) assert.ok(obsIds.has(cmd.observationId));
      if (cmd.revises) assert.ok(obsIds.has(cmd.revises));
    }
  }

  // 4. Priority flip: conflicting observations from swapped sources
  {
    const newSpec = cloneClaim((c) => {
      c.sources[0]!.priority = 2;
      c.sources[1]!.priority = 1;
    });
    const res = analyzeImpact(BASE_CLAIM, newSpec, { runs: 100 });
    assert.equal(res.status, 'DIFFERENCE_FOUND');
    assert.ok((res.witness?.history.evidence.observations.length ?? 0) >= 2);
  }
});

test('separates cosmetic metadata edits and unordered sources cleanly via NO_SEMANTIC_SPEC_CHANGE', () => {
  const renamed = cloneClaim((c) => {
    c.id = 'meridian-amendment-2027-q1-cosmetic';
    c.title = 'Pure Cosmetic Rename';
    c.description = 'Human-readable clarification only.';
    c.provenance = {
      kind: 'synthetic',
      publisher: 'ClaimLint Tests',
      documentTitle: 'Updated Note',
      normalizedFields: ['title'],
      interpretation: 'Cosmetic provenance note edit.',
    };
    c.reference.entityName = 'Meridian Logistics Group';
    c.reference.metricName = 'Quarterly Freight Volume';
    c.reference.metricDefinition =
      'Restated prose without changing definitionId.';
    c.sources[0]!.name = 'Renamed Primary Feed';
    c.sources[0]!.reference = 'https://example.invalid/feed';
    c.policies.dispute!.description = 'Editorial description update only.';
    c.policies.dispute!.reference = 'https://example.invalid/panel';
  });

  const cosmeticReport = analyzeImpact(BASE_CLAIM, renamed, { runs: 100 });
  assert.equal(cosmeticReport.status, 'NO_SEMANTIC_SPEC_CHANGE');
  assert.equal(cosmeticReport.identicalCanonicalSpec, false);
  assert.equal(cosmeticReport.identicalSemanticProjection, true);
  assert.equal(cosmeticReport.structuralDelta.length, 0);
  assert.ok(cosmeticReport.cosmeticChanges.length >= 10);
  assert.equal(cosmeticReport.coverage.generatedSnapshotRuns, 0);
  assert.equal(cosmeticReport.coverage.statefulRuns, 0);
  assert.equal(cosmeticReport.witness, undefined);
  assert.equal(
    digestSemanticProjection(BASE_CLAIM),
    digestSemanticProjection(renamed),
  );

  // Semantically equivalent source array reordering must also produce zero structural delta
  const reorderedSources = cloneClaim((c) => {
    c.sources = [c.sources[2]!, c.sources[1]!, c.sources[0]!];
  });
  const reorderReport = analyzeImpact(BASE_CLAIM, reorderedSources);
  assert.equal(reorderReport.status, 'NO_SEMANTIC_SPEC_CHANGE');
  assert.equal(reorderReport.identicalCanonicalSpec, true);
  assert.equal(reorderReport.identicalSemanticProjection, true);
  assert.equal(reorderReport.structuralDelta.length, 0);
  assert.equal(reorderReport.cosmeticChanges.length, 0);

  // reportingPeriod.calendar IS inspected by resolver.ts and must NOT short-circuit as cosmetic
  const calendarChanged = cloneClaim((c) => {
    c.reference.reportingPeriod.calendar = 'alt-fiscal-calendar';
  });
  const calendarReport = analyzeImpact(BASE_CLAIM, calendarChanged);
  assert.equal(calendarReport.status, 'DIFFERENCE_FOUND');
  assert.equal(calendarReport.identicalSemanticProjection, false);
  assert.ok(
    calendarReport.structuralDelta.some(
      (d) => d.path === '/reference/reportingPeriod/calendar',
    ),
  );

  const identicalReport = analyzeImpact(
    BASE_CLAIM,
    structuredClone(BASE_CLAIM),
  );
  assert.equal(identicalReport.status, 'NO_SEMANTIC_SPEC_CHANGE');
  assert.equal(identicalReport.identicalCanonicalSpec, true);
  assert.equal(identicalReport.identicalSemanticProjection, true);
  assert.equal(identicalReport.structuralDelta.length, 0);
  assert.equal(identicalReport.cosmeticChanges.length, 0);
  assert.equal(identicalReport.coverage.generatedSnapshotRuns, 0);
});

test('reduces structural delta to witness-relevant subset, handles undetermined/coupled constraints, and enriches provenance', () => {
  const report = analyzeImpact(BASE_CLAIM, AMENDED_CLAIM, {
    stateful: true,
    runs: 150,
    statefulRuns: 40,
    oldProvenance: BASE_PROVENANCE,
    newProvenance: AMENDED_PROVENANCE,
    rootDir: process.cwd(),
  });

  assert.equal(report.status, 'DIFFERENCE_FOUND');
  assert.ok(report.witness);
  assert.equal(report.provenanceSummary.provided, true);
  assert.equal(report.provenanceSummary.provenanceChanged, true);
  assert.equal(
    report.provenanceSummary.relation,
    'DIFFERENT_SPEC_CHANGED_BINDINGS',
  );
  assert.equal(report.provenanceSummary.sourceDocumentsChanged, true);
  assert.equal(report.provenanceSummary.sourceBindingsChanged, true);

  const relevantPaths =
    report.witness.deltaReduction.relevantForThisWitness.map((d) => d.path);
  const irrelevantPaths =
    report.witness.deltaReduction.irrelevantForThisWitness.map((d) => d.path);
  assert.ok(relevantPaths.includes('/policies/corrections'));
  assert.ok(irrelevantPaths.includes('/policies/rounding'));

  const attribution = report.witness.provenanceAttribution ?? [];
  const corrBinding = attribution.find(
    (a) => a.claimPath === '/policies/corrections',
  );
  assert.ok(corrBinding);
  assert.equal(
    corrBinding.associatedSourceBindings.old[0]?.document?.id,
    'meridian-rulebook-v1',
  );
  assert.equal(
    corrBinding.associatedSourceBindings.old[0]?.document?.localPath,
    'examples/impact/rulebook-v1.md',
  );
  assert.equal(
    corrBinding.associatedSourceBindings.old[0]?.binding.locator.lineStart,
    19,
  );
  assert.equal(
    corrBinding.associatedSourceBindings.new[0]?.document?.id,
    'meridian-rulebook-v2',
  );
  assert.equal(
    corrBinding.associatedSourceBindings.new[0]?.document?.version,
    '2.0',
  );

  // Coupled static timing constraint -> determinationAt classified undetermined when deadline shifts past old det
  const coupledOld = cloneClaim((c) => {
    c.policies.latePublication = 'reject';
    c.timing.publicationDeadline = '2027-05-01T00:00:00Z';
    c.timing.determinationAt = '2027-05-10T00:00:00Z';
  });
  const coupledNew = cloneClaim((c) => {
    c.policies.latePublication = 'reject';
    c.timing.publicationDeadline = '2027-05-12T00:00:00Z';
    c.timing.determinationAt = '2027-05-14T00:00:00Z';
  });
  const coupledRes = analyzeImpact(coupledOld, coupledNew, { runs: 100 });
  assert.equal(coupledRes.status, 'DIFFERENCE_FOUND');
  assert.ok(
    coupledRes.witness?.deltaReduction.relevantForThisWitness.some(
      (d) => d.path === '/timing/publicationDeadline',
    ),
  );
  assert.ok(
    coupledRes.witness?.deltaReduction.undetermined.some(
      (d) => d.path === '/timing/determinationAt',
    ),
  );

  // Multi-field semantic interaction: neither determinationAt=May10 nor corrections=freezeAtDetermination alone diverges on avail=May11
  const interOld = cloneClaim((c) => {
    c.timing.determinationAt = '2027-05-12T00:00:00Z';
    c.policies.corrections = 'latestUntilSettlement';
  });
  const interNew = cloneClaim((c) => {
    c.timing.determinationAt = '2027-05-10T00:00:00Z';
    c.policies.corrections = 'freezeAtDetermination';
  });
  const interRes = analyzeImpact(interOld, interNew, { runs: 200 });
  assert.equal(interRes.status, 'DIFFERENCE_FOUND');
  const interRel =
    interRes.witness?.deltaReduction.relevantForThisWitness.map(
      (d) => d.path,
    ) ?? [];
  if (
    interRes.witness?.oldResult.reasonCodes.includes('CONDITION_EVALUATED') &&
    compareTime(
      interRes.witness.history.evidence.observations[0]!.availableAt,
      '2027-05-12T00:00:00Z',
    ) <= 0
  ) {
    assert.ok(interRel.includes('/policies/corrections'));
    assert.ok(interRel.includes('/timing/determinationAt'));
  }

  // Coupled source-priority swap groups atomically so both swapped paths are relevant (not lost to undetermined)
  const swapWithExtra = cloneClaim((c) => {
    c.sources[0]!.priority = 2;
    c.sources[1]!.priority = 1;
    c.policies.corporateAction = 'no';
  });
  const swapRes = analyzeImpact(BASE_CLAIM, swapWithExtra, { runs: 100 });
  assert.equal(swapRes.status, 'DIFFERENCE_FOUND');
  const swapRel =
    swapRes.witness?.deltaReduction.relevantForThisWitness.map((d) => d.path) ??
    [];
  assert.ok(swapRel.includes('/sources/0/priority'));
  assert.ok(swapRel.includes('/sources/1/priority'));
  assert.deepEqual(
    swapRes.witness?.deltaReduction.irrelevantForThisWitness.map((d) => d.path),
    ['/policies/corporateAction'],
  );
  assert.deepEqual(swapRes.witness?.deltaReduction.undetermined, []);
});

test('reports SAME_SPEC_DIFFERENT_PROVENANCE cleanly and fails closed on incomplete or stale provenance', () => {
  const editedProv = structuredClone(BASE_PROVENANCE);
  editedProv.bindings[2]!.notes =
    'Updated editorial provenance commentary on title binding.';
  const sameSpecDiffProv = analyzeImpact(BASE_CLAIM, cloneClaim(), {
    oldProvenance: BASE_PROVENANCE,
    newProvenance: editedProv,
    rootDir: process.cwd(),
  });
  assert.equal(sameSpecDiffProv.status, 'NO_SEMANTIC_SPEC_CHANGE');
  assert.equal(sameSpecDiffProv.identicalCanonicalSpec, true);
  assert.equal(sameSpecDiffProv.identicalSemanticProjection, true);
  assert.equal(sameSpecDiffProv.provenanceSummary.provenanceChanged, true);
  assert.equal(
    sameSpecDiffProv.provenanceSummary.relation,
    'SAME_SPEC_DIFFERENT_PROVENANCE',
  );

  const missingPair = analyzeImpact(BASE_CLAIM, AMENDED_CLAIM, {
    oldProvenance: BASE_PROVENANCE,
    rootDir: process.cwd(),
  });
  assert.equal(missingPair.status, 'INVALID_COMPARISON');
  assert.equal(
    missingPair.issues?.[0]?.code,
    'IMPACT_PROVENANCE_PAIR_REQUIRED',
  );

  const staleProv = structuredClone(AMENDED_PROVENANCE);
  staleProv.claimSpecDigest = BASE_PROVENANCE.claimSpecDigest;
  const staleRes = analyzeImpact(BASE_CLAIM, AMENDED_CLAIM, {
    oldProvenance: BASE_PROVENANCE,
    newProvenance: staleProv,
    rootDir: process.cwd(),
  });
  assert.equal(staleRes.status, 'INVALID_COMPARISON');
});

test('enforces replay integrity against tampered results, impacts, digests, and orderings', () => {
  const newSpec = cloneClaim((c) => {
    c.condition.comparator = '>=';
  });
  const analysis = analyzeImpact(BASE_CLAIM, newSpec, { runs: 100 });
  assert.equal(analysis.status, 'DIFFERENCE_FOUND');
  const witness = analysis.witness!;

  assert.equal(
    replayImpactWitness(witness, BASE_CLAIM, newSpec).status,
    'REPLAY_CONFIRMED',
  );

  // Reordering observations in witness history remains canonically valid & confirmed
  const revWitness = structuredClone(witness);
  revWitness.history.evidence.observations.reverse();
  assert.equal(
    replayImpactWitness(revWitness, BASE_CLAIM, newSpec).status,
    'REPLAY_CONFIRMED',
  );

  // Tampered oldResult
  const badOld = structuredClone(witness);
  badOld.oldResult.status = 'YES';
  assert.equal(
    replayImpactWitness(badOld, BASE_CLAIM, newSpec).status,
    'REPLAY_MISMATCH',
  );

  // Tampered primaryImpact / impactClasses
  const badClass = structuredClone(witness);
  badClass.primaryImpact = 'REASON_CHANGE';
  assert.equal(
    replayImpactWitness(badClass, BASE_CLAIM, newSpec).status,
    'REPLAY_MISMATCH',
  );

  // Stale oldSpecDigest (even with identical runtime semantics via title rename)
  const renamedOld = cloneClaim((c) => {
    c.title = 'Renamed Old';
  });
  assert.equal(
    replayImpactWitness(witness, renamedOld, newSpec).status,
    'REPLAY_MISMATCH',
  );

  // Invalid context ordering settlementAttemptAt > asOf
  const badCtx = structuredClone(witness);
  badCtx.history.context.settlementAttemptAt = '2099-01-01T00:00:00Z';
  assert.equal(
    replayImpactWitness(badCtx, BASE_CLAIM, newSpec).status,
    'INVALID_WITNESS',
  );

  // Missing required result field or corrupted provenanceAttribution -> INVALID_WITNESS
  const missingOld = structuredClone(witness) as unknown as Record<
    string,
    unknown
  >;
  delete missingOld.oldResult;
  assert.equal(
    replayImpactWitness(missingOld, BASE_CLAIM, newSpec).status,
    'INVALID_WITNESS',
  );

  const badProvAttr = structuredClone(witness) as unknown as Record<
    string,
    unknown
  >;
  badProvAttr.provenanceAttribution = 'tampered';
  assert.equal(
    replayImpactWitness(badProvAttr, BASE_CLAIM, newSpec).status,
    'INVALID_WITNESS',
  );

  // Swapped OLD/NEW spec order fails replay
  assert.equal(
    replayImpactWitness(witness, newSpec, BASE_CLAIM).status,
    'REPLAY_MISMATCH',
  );

  // Altered history
  const alteredHist = structuredClone(witness);
  alteredHist.history.evidence.observations[0]!.value = '999';
  assert.equal(
    replayImpactWitness(alteredHist, BASE_CLAIM, newSpec).status,
    'REPLAY_MISMATCH',
  );

  // Malformed witness envelope & invalid ClaimSpec
  assert.equal(
    replayImpactWitness({ formatVersion: '9.9' }, BASE_CLAIM, newSpec).status,
    'INVALID_WITNESS',
  );
  assert.equal(
    replayImpactWitness(witness, { bogus: true }, newSpec).status,
    'INVALID_SPEC',
  );
});

test('satisfies metamorphic symmetry, determinism, and hostile input bounds', () => {
  // Symmetry of existence + swapped semantic results
  const flipped = cloneClaim((c) => {
    c.condition.comparator = '>=';
  });
  const ab = analyzeImpact(BASE_CLAIM, flipped, { seed: 42, runs: 80 });
  const ba = analyzeImpact(flipped, BASE_CLAIM, { seed: 42, runs: 80 });
  assert.equal(ab.status, 'DIFFERENCE_FOUND');
  assert.equal(ba.status, 'DIFFERENCE_FOUND');
  assert.equal(ab.witness?.primaryImpact, 'OUTCOME_FLIP');
  assert.equal(ba.witness?.primaryImpact, 'OUTCOME_FLIP');
  assert.equal(ab.witness?.oldResult.status, ba.witness?.newResult.status);
  assert.equal(ab.witness?.newResult.status, ba.witness?.oldResult.status);

  // Seed determinism
  const det1 = analyzeImpact(BASE_CLAIM, AMENDED_CLAIM, {
    seed: 12345,
    runs: 100,
    stateful: true,
    statefulRuns: 30,
  });
  const det2 = analyzeImpact(BASE_CLAIM, AMENDED_CLAIM, {
    seed: 12345,
    runs: 100,
    stateful: true,
    statefulRuns: 30,
  });
  assert.equal(canonicalJson(det1.witness), canonicalJson(det2.witness));

  // Unsupported future schemaVersion
  const futureSpec = { ...cloneClaim(), schemaVersion: '2.0' };
  const unsupported = analyzeImpact(BASE_CLAIM, futureSpec);
  assert.equal(unsupported.status, 'UNSUPPORTED_COMPARISON');

  // Invalid spec & invalid bounds
  const invalidSpec = analyzeImpact(BASE_CLAIM, { not: 'a claim' });
  assert.equal(invalidSpec.status, 'INVALID_COMPARISON');
  const badRunsZero = analyzeImpact(BASE_CLAIM, AMENDED_CLAIM, { runs: 0 });
  assert.equal(badRunsZero.status, 'INVALID_COMPARISON');
  const badOpts = analyzeImpact(BASE_CLAIM, AMENDED_CLAIM, { runs: -5 });
  assert.equal(badOpts.status, 'INVALID_COMPARISON');
  const hugeOpts = analyzeImpact(BASE_CLAIM, AMENDED_CLAIM, {
    runs: 9999999,
  });
  assert.equal(hugeOpts.status, 'INVALID_COMPARISON');
  const badStateful = analyzeImpact(BASE_CLAIM, AMENDED_CLAIM, {
    statefulRuns: 999999,
  });
  assert.equal(badStateful.status, 'INVALID_COMPARISON');
});

test('enforces byte-identical raw shared history across hard diffs and preserves version-relative EVIDENCE_INTEGRITY', () => {
  const hardCases: Array<[string, ClaimSpecV1, ClaimSpecV1]> = [
    [
      'source added',
      cloneClaim((c) => {
        c.sources = [c.sources[0]!];
      }),
      cloneClaim((c) => {
        c.sources = [c.sources[0]!, c.sources[1]!];
      }),
    ],
    [
      'source removed',
      cloneClaim((c) => {
        c.sources = [c.sources[0]!, c.sources[1]!];
      }),
      cloneClaim((c) => {
        c.sources = [c.sources[0]!];
      }),
    ],
    [
      'priority changed',
      cloneClaim(),
      cloneClaim((c) => {
        c.sources[0]!.priority = 2;
        c.sources[1]!.priority = 1;
      }),
    ],
    [
      'replacement graph changed',
      cloneClaim(),
      cloneClaim((c) => {
        c.policies.sourceReplacement = 'review';
      }),
    ],
    [
      'timing boundaries differ',
      cloneClaim((c) => {
        c.policies.latePublication = 'reject';
      }),
      cloneClaim((c) => {
        c.policies.latePublication = 'reject';
        c.timing.publicationDeadline = '2027-05-05T00:00:00Z';
      }),
    ],
    [
      'units differ',
      cloneClaim(),
      cloneClaim((c) => {
        c.reference.unit = 'USD_billion';
      }),
    ],
    [
      'correction/finality differs',
      cloneClaim(),
      cloneClaim((c) => {
        c.policies.corrections = 'freezeAtDetermination';
      }),
    ],
  ];

  for (const [label, oldSpec, newSpec] of hardCases) {
    const res = analyzeImpact(oldSpec, newSpec);
    assert.equal(
      res.status,
      'DIFFERENCE_FOUND',
      `${label}: expected DIFFERENCE_FOUND`,
    );
    const rawSerialized = JSON.stringify({
      evidence: res.witness!.history.evidence,
      context: res.witness!.history.context,
    });
    const parsedForOld = JSON.parse(rawSerialized) as SharedHistory;
    const parsedForNew = JSON.parse(rawSerialized) as SharedHistory;
    assert.equal(digest(parsedForOld), digest(parsedForNew));
    const oldOut = canonicalResolutionResult(
      resolve(oldSpec, parsedForOld.evidence, parsedForOld.context),
    );
    const newOut = canonicalResolutionResult(
      resolve(newSpec, parsedForNew.evidence, parsedForNew.context),
    );
    assert.equal(canonicalJson(oldOut), canonicalJson(res.witness!.oldResult));
    assert.equal(canonicalJson(newOut), canonicalJson(res.witness!.newResult));
    assert.notEqual(canonicalJson(oldOut), canonicalJson(newOut));
  }

  // Version-relative EVIDENCE_INTEGRITY (cross-unit revision exact vs convertUSD) must not be suppressed by shrinking
  const oldExact = cloneClaim((c) => {
    c.policies.units = 'exact';
  });
  const newConvert = cloneClaim((c) => {
    c.policies.units = 'convertUSD';
  });
  const crossUnitHistory: SharedHistory = {
    evidence: {
      observations: [
        {
          id: 'obs-u-parent',
          entityId: oldExact.reference.entityId,
          metricId: oldExact.reference.metricId,
          definitionId: oldExact.reference.definitionId,
          reportingPeriod: oldExact.reference.reportingPeriod,
          sourceId: oldExact.sources[0]!.id,
          value: '105000000',
          unit: 'USD',
          status: 'final',
          publishedAt: oldExact.timing.observationEnd,
          availableAt: oldExact.timing.observationEnd,
        },
        {
          id: 'obs-u-child',
          revises: 'obs-u-parent',
          entityId: oldExact.reference.entityId,
          metricId: oldExact.reference.metricId,
          definitionId: oldExact.reference.definitionId,
          reportingPeriod: oldExact.reference.reportingPeriod,
          sourceId: oldExact.sources[0]!.id,
          value: '105',
          unit: 'USD_million',
          status: 'final',
          publishedAt: oldExact.timing.publicationDeadline,
          availableAt: oldExact.timing.publicationDeadline,
        },
      ],
      events: [],
    },
    context: { asOf: oldExact.timing.settlementAt },
  };
  assert.equal(hasGenericIntegrityDefect(crossUnitHistory), false);
  const crossUnitWithSettle: SharedHistory = {
    ...crossUnitHistory,
    context: {
      asOf: oldExact.timing.settlementAt,
      settlementAttemptAt: oldExact.timing.settlementAt,
    },
  };
  const shrunkCross = shrinkWitnessHistory(
    oldExact,
    newConvert,
    crossUnitWithSettle,
    buildComparisonUniverse(oldExact, newConvert),
  );
  assert.equal(shrunkCross.history.context.settlementAttemptAt, undefined);
  const shrunkOldSem = canonicalResolutionResult(
    resolve(
      oldExact,
      shrunkCross.history.evidence,
      shrunkCross.history.context,
    ),
  );
  const shrunkNewSem = canonicalResolutionResult(
    resolve(
      newConvert,
      shrunkCross.history.evidence,
      shrunkCross.history.context,
    ),
  );
  assert.notEqual(canonicalJson(shrunkOldSem), canonicalJson(shrunkNewSem));
  assert.equal(hasGenericIntegrityDefect(shrunkCross.history), false);

  // Version-relative EVIDENCE_INTEGRITY witness replays cleanly without suppression
  const rawCrossOld = canonicalResolutionResult(
    resolve(oldExact, crossUnitHistory.evidence, crossUnitHistory.context),
  );
  const rawCrossNew = canonicalResolutionResult(
    resolve(newConvert, crossUnitHistory.evidence, crossUnitHistory.context),
  );
  assert.ok(rawCrossOld.reasonCodes.includes('EVIDENCE_INTEGRITY'));
  assert.ok(rawCrossNew.reasonCodes.includes('CONDITION_EVALUATED'));
  const crossClassified = classifyImpact(
    rawCrossOld,
    rawCrossNew,
    crossUnitHistory,
    oldExact,
    newConvert,
  );
  const crossReplay = replayImpactWitness(
    {
      formatVersion: IMPACT_FORMAT_VERSION,
      oldSpecDigest: digestClaimSpec(oldExact),
      newSpecDigest: digestClaimSpec(newConvert),
      seed: 1,
      searchProfile: 'default',
      searchMode: 'directed-snapshot',
      structuralDelta: [],
      history: crossUnitHistory,
      oldResult: rawCrossOld,
      newResult: rawCrossNew,
      primaryImpact: crossClassified.primaryImpact,
      impactClasses: crossClassified.impactClasses,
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
        relevantForThisWitness: [],
        irrelevantForThisWitness: [],
        undetermined: [],
        note: 'Cross-unit witness.',
      },
      referenceVerification: { verified: false, mode: 'typescript-only' },
    },
    oldExact,
    newConvert,
  );
  assert.equal(crossReplay.status, 'REPLAY_CONFIRMED');

  // Generic integrity defects (dangling revises, availableAt < publishedAt) MUST be detected
  const danglingDefect = structuredClone(crossUnitHistory);
  danglingDefect.evidence.observations = [
    danglingDefect.evidence.observations[1]!,
  ];
  assert.equal(hasGenericIntegrityDefect(danglingDefect), true);
  const backwardTime = structuredClone(crossUnitHistory);
  backwardTime.evidence.observations[0]!.availableAt =
    backwardTime.evidence.observations[0]!.publishedAt;
  backwardTime.evidence.observations[1]!.availableAt = '2027-01-01T00:00:00Z';
  assert.equal(hasGenericIntegrityDefect(backwardTime), true);
});

test('handles Temporal min/max bounds and large >2^53 negative/positive strikes without overflow', () => {
  const minOld = cloneClaim((c) => {
    c.timing = {
      observationStart: '-271821-04-20T00:00:00Z',
      observationEnd: '-271821-04-21T00:00:00Z',
      publicationDeadline: '-271821-04-22T00:00:00Z',
      determinationAt: '-271821-04-23T00:00:00Z',
      settlementAt: '-271821-04-24T00:00:00Z',
    };
    c.reference.reportingPeriod = {
      ...c.reference.reportingPeriod,
      start: '-271821-04-20T00:00:00Z',
      end: '-271821-04-21T00:00:00Z',
    };
  });
  const minNew = structuredClone(minOld);
  minNew.condition.comparator = '>=';
  assert.equal(
    analyzeImpact(minOld, minNew, { runs: 20, statefulRuns: 5 }).status,
    'DIFFERENCE_FOUND',
  );

  const maxOld = cloneClaim((c) => {
    c.timing = {
      observationStart: '+275760-09-12T23:59:50Z',
      observationEnd: '+275760-09-12T23:59:55Z',
      publicationDeadline: '+275760-09-12T23:59:58Z',
      determinationAt: '+275760-09-13T00:00:00Z',
      settlementAt: '+275760-09-13T00:00:00Z',
    };
    c.reference.reportingPeriod = {
      ...c.reference.reportingPeriod,
      start: '+275760-09-12T23:59:50Z',
      end: '+275760-09-12T23:59:55Z',
    };
  });
  const maxNew = structuredClone(maxOld);
  maxNew.condition.comparator = '>=';
  assert.equal(
    analyzeImpact(maxOld, maxNew, { runs: 20, statefulRuns: 5 }).status,
    'DIFFERENCE_FOUND',
  );

  const bigOld = cloneClaim((c) => {
    c.condition.strike = '-9007199254740993';
  });
  const bigNew = cloneClaim((c) => {
    c.condition.strike = '-9007199254740992';
  });
  const bigRes = analyzeImpact(bigOld, bigNew, { runs: 40 });
  assert.equal(bigRes.status, 'DIFFERENCE_FOUND');
  assert.equal(
    bigRes.witness?.history.evidence.observations[0]?.value,
    '-9007199254740992',
  );
});

test('verifies local 1-minimality under all configured shrink operators and exhaustive taxonomy table', () => {
  const archetypes: Array<[string, ClaimSpecV1, ClaimSpecV1]> = [
    [
      'comparator',
      BASE_CLAIM,
      cloneClaim((c) => {
        c.condition.comparator = '>=';
      }),
    ],
    [
      'corrections-review',
      BASE_CLAIM,
      cloneClaim((c) => {
        c.policies.corrections = 'review';
      }),
    ],
    [
      'source-authority',
      BASE_CLAIM,
      cloneClaim((c) => {
        c.sources[0]!.priority = 2;
        c.sources[1]!.priority = 1;
      }),
    ],
    [
      'missing-data',
      BASE_CLAIM,
      cloneClaim((c) => {
        delete c.policies.missingData;
      }),
    ],
    [
      'provisional',
      BASE_CLAIM,
      cloneClaim((c) => {
        c.policies.provisional = 'accept';
      }),
    ],
  ];

  for (const [label, oldSpec, newSpec] of archetypes) {
    const res = analyzeImpact(oldSpec, newSpec, { runs: 100 });
    assert.equal(res.status, 'DIFFERENCE_FOUND', label);
    const w = res.witness!;
    const stillValidAndSmaller = (cand: SharedHistory) => {
      if (hasGenericIntegrityDefect(cand)) return false;
      const rOld = canonicalResolutionResult(
        resolve(oldSpec, cand.evidence, cand.context),
      );
      const rNew = canonicalResolutionResult(
        resolve(newSpec, cand.evidence, cand.context),
      );
      return canonicalJson(rOld) !== canonicalJson(rNew);
    };
    if (w.history.context.settlementAttemptAt !== undefined) {
      const noSettle: SharedHistory = {
        evidence: w.history.evidence,
        context: { asOf: w.history.context.asOf },
      };
      assert.equal(
        stillValidAndSmaller(noSettle),
        false,
        `${label}: settlementAttemptAt should not be droppable`,
      );
    }
    for (let i = 0; i < w.history.evidence.events.length; i++) {
      const dropEvt: SharedHistory = {
        ...w.history,
        evidence: {
          observations: w.history.evidence.observations,
          events: w.history.evidence.events.filter((_, idx) => idx !== i),
        },
      };
      assert.equal(
        stillValidAndSmaller(dropEvt),
        false,
        `${label}: event ${i} should not be droppable`,
      );
    }
    for (let i = 0; i < w.history.evidence.observations.length; i++) {
      const dropObs: SharedHistory = {
        ...w.history,
        evidence: {
          observations: w.history.evidence.observations.filter(
            (_, idx) => idx !== i,
          ),
          events: w.history.evidence.events,
        },
      };
      assert.equal(
        stillValidAndSmaller(dropObs),
        false,
        `${label}: obs ${i} should not be droppable`,
      );
      if (w.history.evidence.observations[i]!.revises !== undefined) {
        const detachRev = structuredClone(w.history);
        delete detachRev.evidence.observations[i]!.revises;
        assert.equal(
          stillValidAndSmaller(detachRev),
          false,
          `${label}: revises on obs ${i} should not be detachable`,
        );
      }
      if (
        w.history.evidence.observations[i]!.availableAt !==
        w.history.evidence.observations[i]!.publishedAt
      ) {
        const collapseAvail = structuredClone(w.history);
        collapseAvail.evidence.observations[i]!.availableAt =
          collapseAvail.evidence.observations[i]!.publishedAt;
        assert.equal(
          stillValidAndSmaller(collapseAvail),
          false,
          `${label}: availableAt on obs ${i} should not be collapsible`,
        );
      }
    }
  }

  // Table-driven taxonomy precedence verification
  const emptyH: SharedHistory = {
    evidence: { observations: [], events: [] },
    context: { asOf: BASE_CLAIM.timing.settlementAt },
  };
  const taxCases: Array<
    [SemanticResolution, SemanticResolution, string, string[]]
  > = [
    [
      {
        status: 'YES',
        terminal: true,
        payout: { currency: 'USD', amount: '1' },
        reasonCodes: ['CONDITION_EVALUATED'],
        evidenceUsed: ['obs-1'],
      },
      {
        status: 'NO',
        terminal: true,
        payout: { currency: 'USD', amount: '0' },
        reasonCodes: ['CONDITION_EVALUATED'],
        evidenceUsed: ['obs-1'],
      },
      'OUTCOME_FLIP',
      ['OUTCOME_FLIP', 'PAYOUT_CHANGE', 'STATUS_CHANGE'],
    ],
    [
      {
        status: 'YES',
        terminal: true,
        payout: { currency: 'USD', amount: '1' },
        reasonCodes: ['CONDITION_EVALUATED'],
        evidenceUsed: ['obs-1'],
      },
      {
        status: 'REVIEW_REQUIRED',
        terminal: false,
        reviewProcessId: 'panel-1',
        reasonCodes: ['SOURCE_CONFLICT_REVIEW'],
        evidenceUsed: ['obs-1'],
      },
      'TERMINALITY_CHANGE',
      [
        'TERMINALITY_CHANGE',
        'PAYOUT_CHANGE',
        'STATUS_CHANGE',
        'REVIEW_ROUTING_CHANGE',
      ],
    ],
    [
      {
        status: 'YES',
        terminal: true,
        payout: { currency: 'USD', amount: '1' },
        reasonCodes: ['CONDITION_EVALUATED'],
        evidenceUsed: ['obs-1'],
      },
      {
        status: 'YES',
        terminal: true,
        payout: { currency: 'USD', amount: '0.5' },
        reasonCodes: ['CONDITION_EVALUATED'],
        evidenceUsed: ['obs-1'],
      },
      'PAYOUT_CHANGE',
      ['PAYOUT_CHANGE'],
    ],
    [
      {
        status: 'YES',
        terminal: true,
        payout: { currency: 'USD', amount: '1' },
        reasonCodes: ['CONDITION_EVALUATED'],
        evidenceUsed: ['obs-1'],
      },
      {
        status: 'YES',
        terminal: false,
        reasonCodes: ['CONDITION_EVALUATED'],
        evidenceUsed: ['obs-1'],
      },
      'TERMINALITY_CHANGE',
      ['TERMINALITY_CHANGE', 'PAYOUT_CHANGE'],
    ],
  ];
  for (const [oldS, newS, expectedPrimary, expectedSubset] of taxCases) {
    const out = classifyImpact(oldS, newS, emptyH);
    assert.equal(out.primaryImpact, expectedPrimary);
    assert.equal(
      out.impactClasses.includes('OUTCOME_FLIP'),
      expectedPrimary === 'OUTCOME_FLIP',
    );
    for (const c of expectedSubset) {
      assert.ok(
        out.impactClasses.includes(c as (typeof out.impactClasses)[number]),
      );
    }
  }
});

test('CLI impact and impact replay exit codes, JSON output, and MarketSpec complementarity work end-to-end', async () => {
  const workDir = await mkdtemp(path.join(tmpdir(), 'claimlint-impact-cli-'));
  try {
    const witnessPath = path.join(workDir, 'witness.json');
    const diffCli = runCli(
      'impact',
      'examples/impact/claim-v1.json',
      'examples/impact/claim-v2.json',
      '--old-provenance',
      'examples/impact/provenance-v1.json',
      '--new-provenance',
      'examples/impact/provenance-v2.json',
      '--stateful',
      '--root',
      '.',
      '--witness-out',
      witnessPath,
      '--format',
      'json',
    );
    assert.equal(diffCli.status, 1, diffCli.stderr);
    const parsedDiff = JSON.parse(diffCli.stdout) as {
      formatVersion: string;
      status: string;
      witness?: {
        primaryImpact: string;
        referenceVerification: { verified: boolean; mode: string };
      };
    };
    assert.equal(parsedDiff.formatVersion, IMPACT_FORMAT_VERSION);
    assert.equal(parsedDiff.status, 'DIFFERENCE_FOUND');
    assert.equal(parsedDiff.witness?.referenceVerification.verified, false);
    assert.equal(
      parsedDiff.witness?.referenceVerification.mode,
      'typescript-only',
    );

    const replayCli = runCli(
      'impact',
      'replay',
      witnessPath,
      'examples/impact/claim-v1.json',
      'examples/impact/claim-v2.json',
      '--format',
      'json',
    );
    assert.equal(replayCli.status, 0, replayCli.stderr);
    assert.equal(JSON.parse(replayCli.stdout).status, 'REPLAY_CONFIRMED');

    const badReplayCli = runCli(
      'impact',
      'replay',
      witnessPath,
      'examples/impact/claim-v1.json',
      'examples/impact/claim-v1.json',
      '--format',
      'json',
    );
    assert.equal(badReplayCli.status, 1);
    assert.equal(JSON.parse(badReplayCli.stdout).status, 'REPLAY_MISMATCH');

    const malformedPath = path.join(workDir, 'bad-witness.json');
    await writeFile(malformedPath, '{"formatVersion":"9.9"}', 'utf8');
    const badWitnessCli = runCli(
      'impact',
      'replay',
      malformedPath,
      'examples/impact/claim-v1.json',
      'examples/impact/claim-v2.json',
      '--format',
      'json',
    );
    assert.equal(badWitnessCli.status, 2);
    assert.equal(JSON.parse(badWitnessCli.stdout).status, 'INVALID_WITNESS');

    // Cosmetic rename file via CLI exits 0
    const renamedPath = path.join(workDir, 'renamed.json');
    await writeFile(
      renamedPath,
      JSON.stringify(
        cloneClaim((c) => {
          c.title = 'Renamed CLI Test';
        }),
      ),
      'utf8',
    );
    const noDiffCli = runCli(
      'impact',
      'examples/impact/claim-v1.json',
      renamedPath,
      '--format',
      'json',
    );
    assert.equal(noDiffCli.status, 0, noDiffCli.stderr);
    assert.equal(
      JSON.parse(noDiffCli.stdout).status,
      'NO_SEMANTIC_SPEC_CHANGE',
    );

    // Default CLI without --stateful still detects lifecycle/corrections changes cleanly
    const defaultLifecycleCli = runCli(
      'impact',
      'examples/impact/claim-v1.json',
      'examples/impact/claim-v2.json',
      '--format',
      'json',
    );
    assert.equal(defaultLifecycleCli.status, 1);
    assert.equal(
      JSON.parse(defaultLifecycleCli.stdout).status,
      'DIFFERENCE_FOUND',
    );

    const invalidCli = runCli(
      'impact',
      'examples/impact/claim-v1.json',
      'nonexistent-claim-file.json',
    );
    assert.equal(invalidCli.status, 2);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }

  // MarketSpec complementarity demo
  const marketSpecSummary = runMarketSpecImpactDemo();
  assert.deepEqual(marketSpecSummary.failures, []);
  assert.equal(marketSpecSummary.cases.length, 2);
});

test('independent Python reference implementation confirms Impact corpus witnesses', async () => {
  const refSummary = await verifyImpactCorpusWithPython();
  assert.deepEqual(refSummary.failures, []);
  assert.equal(refSummary.totalPairs, 8);
  assert.equal(refSummary.witnessesConfirmed, 7);
  assert.equal(refSummary.noDiffVerified, 1);
});

test('public classifier preserves precedence for simultaneous outcome, terminality, payout, routing, and finality changes', () => {
  const ctx = { asOf: BASE_CLAIM.timing.settlementAt };
  const ev = {
    evidence: {
      observations: [
        {
          id: 'obs-1',
          entityId: BASE_CLAIM.reference.entityId,
          metricId: BASE_CLAIM.reference.metricId,
          definitionId: BASE_CLAIM.reference.definitionId,
          reportingPeriod: BASE_CLAIM.reference.reportingPeriod,
          sourceId: BASE_CLAIM.sources[0]!.id,
          value: '100',
          unit: BASE_CLAIM.reference.unit,
          status: 'final' as const,
          publishedAt: BASE_CLAIM.timing.observationEnd,
          availableAt: BASE_CLAIM.timing.observationEnd,
        },
      ],
      events: [],
    },
    context: ctx,
  };
  const altSpec = cloneClaim((c) => {
    c.condition.comparator = '>=';
    c.payout.yes = '0.9';
  });
  const oldSem = canonicalResolutionResult(
    resolve(BASE_CLAIM, ev.evidence, ev.context),
  );
  const newSem = canonicalResolutionResult(
    resolve(altSpec, ev.evidence, ev.context),
  );
  assert.notEqual(digestClaimSpec(BASE_CLAIM), digestClaimSpec(altSpec));
  const c = classifyImpact(oldSem, newSem, ev, BASE_CLAIM, altSpec);
  assert.equal(c.primaryImpact, 'OUTCOME_FLIP');
  assert.ok(c.impactClasses.includes('PAYOUT_CHANGE'));
  assert.ok(c.impactClasses.includes('STATUS_CHANGE'));
});

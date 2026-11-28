import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { adaptMarketSpecContract } from '../interop/marketspec/adapter.js';
import { canonicalJson } from '../src/canonical.js';
import {
  canonicalResolutionResult,
  digestClaimSpec,
  digestResolutionResult,
} from '../src/identity.js';
import {
  analyzeImpact,
  IMPACT_FORMAT_VERSION,
  replayImpactWitness,
  type ImpactWitnessV1,
  type ReferenceVerificationRecord,
} from '../src/impact.js';
import {
  EvaluationContextSchema,
  EvidenceSetSchema,
  type ClaimSpecV1,
} from '../src/model.js';
import { validateClaim } from '../src/validation.js';
import { PythonReferenceClient } from './differential.js';

export interface WitnessReferenceResult {
  verified: boolean;
  failures: string[];
  verification: ReferenceVerificationRecord;
  stampedWitness?: ImpactWitnessV1;
}

export async function verifyImpactWitnessWithPython(
  witness: ImpactWitnessV1,
  oldInput: unknown,
  newInput: unknown,
  client?: PythonReferenceClient,
): Promise<WitnessReferenceResult> {
  const failures: string[] = [];

  if (witness.formatVersion !== IMPACT_FORMAT_VERSION) {
    failures.push(
      `Unsupported witness formatVersion: ${String(witness.formatVersion)}`,
    );
  }

  const tsReplay = replayImpactWitness(witness, oldInput, newInput);
  if (!tsReplay.valid) {
    failures.push(...tsReplay.failures);
  }

  const oldVal = validateClaim(oldInput);
  const newVal = validateClaim(newInput);
  const ev = EvidenceSetSchema.safeParse(witness.history?.evidence);
  const ctx = EvaluationContextSchema.safeParse(witness.history?.context);
  if (!oldVal.valid || !newVal.valid || !ev.success || !ctx.success) {
    failures.push('Invalid OLD/NEW ClaimSpec or malformed witness history');
    return {
      verified: false,
      failures,
      verification: {
        verified: false,
        mode: 'typescript-only',
        failures,
      },
    };
  }

  const ownClient = client === undefined;
  const activeClient = client ?? new PythonReferenceClient();
  try {
    const [pyOld, pyNew] = await activeClient.evaluateBatch([
      { spec: oldInput, evidence: ev.data, context: ctx.data },
      { spec: newInput, evidence: ev.data, context: ctx.data },
    ]);

    if (!pyOld || !pyNew) {
      failures.push('Python reference returned incomplete batch');
    } else {
      const pyOldSem = canonicalResolutionResult(pyOld.semantic);
      const pyNewSem = canonicalResolutionResult(pyNew.semantic);

      const tsMatchesPythonOld =
        canonicalJson(pyOldSem) === canonicalJson(witness.oldResult);
      const tsMatchesPythonNew =
        canonicalJson(pyNewSem) === canonicalJson(witness.newResult);

      if (!tsMatchesPythonOld) {
        failures.push(
          `TS OLD (${canonicalJson(witness.oldResult)}) != Python OLD (${canonicalJson(pyOldSem)})`,
        );
      }
      if (!tsMatchesPythonNew) {
        failures.push(
          `TS NEW (${canonicalJson(witness.newResult)}) != Python NEW (${canonicalJson(pyNewSem)})`,
        );
      }
      if (
        digestResolutionResult(pyOldSem) === digestResolutionResult(pyNewSem)
      ) {
        failures.push(
          'Python reference resolved OLD and NEW identically on witness',
        );
      }

      if (failures.length === 0) {
        const verification: ReferenceVerificationRecord = {
          verified: true,
          mode: 'python-reference-confirmed',
          tsMatchesPythonOld: true,
          tsMatchesPythonNew: true,
        };
        return {
          verified: true,
          failures: [],
          verification,
          stampedWitness: {
            ...witness,
            referenceVerification: verification,
          },
        };
      }

      const verification: ReferenceVerificationRecord = {
        verified: false,
        mode: 'typescript-only',
        tsMatchesPythonOld,
        tsMatchesPythonNew,
        failures,
      };
      return {
        verified: false,
        failures,
        verification,
      };
    }
  } finally {
    if (ownClient) {
      await activeClient.close();
    }
  }

  return {
    verified: false,
    failures,
    verification: {
      verified: false,
      mode: 'typescript-only',
      failures,
    },
  };
}

export async function verifyImpactCorpusWithPython(): Promise<{
  totalPairs: number;
  witnessesConfirmed: number;
  noDiffVerified: number;
  failures: string[];
}> {
  const broken = JSON.parse(
    readFileSync('examples/broken-demo.json', 'utf8'),
  ) as ClaimSpecV1;
  const hardened = JSON.parse(
    readFileSync('examples/hardened-demo.json', 'utf8'),
  ) as ClaimSpecV1;
  const base = structuredClone(hardened);

  const pairs: Array<{
    id: string;
    oldSpec: ClaimSpecV1;
    newSpec: ClaimSpecV1;
    expectWitness: boolean;
  }> = [
    {
      id: 'broken-to-hardened',
      oldSpec: broken,
      newSpec: hardened,
      expectWitness: true,
    },
    {
      id: 'comparator-gt-vs-gte',
      oldSpec: base,
      newSpec: {
        ...structuredClone(base),
        condition: { ...base.condition, comparator: '>=' },
      },
      expectWitness: true,
    },
    {
      id: 'corrections-latest-vs-freeze',
      oldSpec: {
        ...structuredClone(base),
        policies: { ...base.policies, corrections: 'latestUntilSettlement' },
      },
      newSpec: base,
      expectWitness: true,
    },
    {
      id: 'source-priority-swap',
      oldSpec: base,
      newSpec: (() => {
        const swapped = structuredClone(base);
        swapped.sources[0]!.priority = 2;
        swapped.sources[1]!.priority = 1;
        return swapped;
      })(),
      expectWitness: true,
    },
    {
      id: 'missing-data-review-vs-no',
      oldSpec: base,
      newSpec: {
        ...structuredClone(base),
        policies: { ...base.policies, missingData: 'no' },
      },
      expectWitness: true,
    },
    {
      id: 'marketspec-tie-behavior',
      oldSpec: adaptMarketSpecContract({
        schema_version: '0.1',
        market_id: 'impact-ref',
        event_id: 'tie',
        predicate: { operator: 'above', threshold: '100.00' },
        window: {
          start: '2026-09-19T00:00:00Z',
          end: '2026-09-20T00:00:00Z',
          timezone: 'UTC',
        },
        source: { id: 'official-feed', field: 'value' },
        aggregation: 'last',
        sampling: 'all',
        revision_policy: 'final_only',
        tie_behavior: 'no',
        fallback: 'unknown',
        outcomes: {
          yes: 'YES',
          no: 'NO',
          unknown: 'UNKNOWN',
          invalid: 'INVALID',
        },
      }).claimSpec,
      newSpec: adaptMarketSpecContract({
        schema_version: '0.1',
        market_id: 'impact-ref',
        event_id: 'tie',
        predicate: { operator: 'above', threshold: '100.00' },
        window: {
          start: '2026-09-19T00:00:00Z',
          end: '2026-09-20T00:00:00Z',
          timezone: 'UTC',
        },
        source: { id: 'official-feed', field: 'value' },
        aggregation: 'last',
        sampling: 'all',
        revision_policy: 'final_only',
        tie_behavior: 'yes',
        fallback: 'unknown',
        outcomes: {
          yes: 'YES',
          no: 'NO',
          unknown: 'UNKNOWN',
          invalid: 'INVALID',
        },
      }).claimSpec,
      expectWitness: true,
    },
    {
      id: 'marketspec-revision-policy',
      oldSpec: adaptMarketSpecContract({
        schema_version: '0.1',
        market_id: 'impact-ref',
        event_id: 'rev',
        predicate: { operator: 'above', threshold: '100.00' },
        window: {
          start: '2026-09-19T00:00:00Z',
          end: '2026-09-20T00:00:00Z',
          timezone: 'UTC',
        },
        source: { id: 'official-feed', field: 'value' },
        aggregation: 'last',
        sampling: 'all',
        revision_policy: 'latest',
        tie_behavior: 'no',
        fallback: 'unknown',
        outcomes: {
          yes: 'YES',
          no: 'NO',
          unknown: 'UNKNOWN',
          invalid: 'INVALID',
        },
      }).claimSpec,
      newSpec: adaptMarketSpecContract({
        schema_version: '0.1',
        market_id: 'impact-ref',
        event_id: 'rev',
        predicate: { operator: 'above', threshold: '100.00' },
        window: {
          start: '2026-09-19T00:00:00Z',
          end: '2026-09-20T00:00:00Z',
          timezone: 'UTC',
        },
        source: { id: 'official-feed', field: 'value' },
        aggregation: 'last',
        sampling: 'all',
        revision_policy: 'final_only',
        tie_behavior: 'no',
        fallback: 'unknown',
        outcomes: {
          yes: 'YES',
          no: 'NO',
          unknown: 'UNKNOWN',
          invalid: 'INVALID',
        },
      }).claimSpec,
      expectWitness: true,
    },
    {
      id: 'cosmetic-only-title-edit',
      oldSpec: base,
      newSpec: {
        ...structuredClone(base),
        title: 'Renamed Claim Label Without Behavioral Change',
      },
      expectWitness: false,
    },
  ];

  const client = new PythonReferenceClient();
  const failures: string[] = [];
  let witnessesConfirmed = 0;
  let noDiffVerified = 0;

  try {
    for (const pair of pairs) {
      const report = analyzeImpact(pair.oldSpec, pair.newSpec);
      if (pair.expectWitness) {
        if (report.status !== 'DIFFERENCE_FOUND' || !report.witness) {
          failures.push(
            `${pair.id}: expected DIFFERENCE_FOUND, got ${report.status}`,
          );
          continue;
        }
        const pyCheck = await verifyImpactWitnessWithPython(
          report.witness,
          pair.oldSpec,
          pair.newSpec,
          client,
        );
        if (!pyCheck.verified) {
          failures.push(
            `${pair.id}: Python confirmation failed: ${pyCheck.failures.join('; ')}`,
          );
          continue;
        }
        if (digestClaimSpec(pair.oldSpec) === digestClaimSpec(pair.newSpec)) {
          failures.push(`${pair.id}: specs should not share digest`);
          continue;
        }
        witnessesConfirmed += 1;
      } else {
        if (report.status !== 'NO_SEMANTIC_SPEC_CHANGE') {
          failures.push(
            `${pair.id}: expected NO_SEMANTIC_SPEC_CHANGE, got ${report.status}`,
          );
          continue;
        }
        noDiffVerified += 1;
      }
    }
  } finally {
    await client.close();
  }

  return {
    totalPairs: pairs.length,
    witnessesConfirmed,
    noDiffVerified,
    failures,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const args = process.argv.slice(2);
  if (args.length === 3) {
    const [witnessPath, oldPath, newPath] = args as [string, string, string];
    const witness = JSON.parse(
      readFileSync(witnessPath, 'utf8'),
    ) as ImpactWitnessV1;
    const oldInput = JSON.parse(readFileSync(oldPath, 'utf8')) as unknown;
    const newInput = JSON.parse(readFileSync(newPath, 'utf8')) as unknown;
    const res = await verifyImpactWitnessWithPython(
      witness,
      oldInput,
      newInput,
    );
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    if (!res.verified) process.exitCode = 1;
  } else if (args.length === 0) {
    const summary = await verifyImpactCorpusWithPython();
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    if (summary.failures.length > 0) process.exitCode = 1;
  } else {
    process.stderr.write(
      'Usage: tsx adversarial/impact-reference.ts [<witness.json> <old.json> <new.json>]\n',
    );
    process.exitCode = 2;
  }
}

export function rootRepoPath(): string {
  return fileURLToPath(new URL('..', import.meta.url));
}

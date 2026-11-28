import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateProvenanceManifest } from '../../src/provenance.js';
import {
  adaptMarketSpecContract,
  adaptMarketSpecEvidence,
  MarketSpecAdapterError,
  runAdversarialInteropCheck,
  verifyMarketSpecEquivalence,
  type MarketSpecOutcomeStatus,
} from './adapter.js';

interface SupportedCorpusCase {
  id: string;
  source: string;
  contract: unknown;
  evidence: unknown;
  expectedMarketSpec: {
    contract_hash?: string;
    evidence_hash?: string;
    status: MarketSpecOutcomeStatus;
    reason: string;
  };
  expectedClaimLintStatus: 'YES' | 'NO' | 'UNDEFINED';
}

interface RejectedCorpusCase {
  id: string;
  source: string;
  stage: 'contract' | 'evidence';
  expectedErrorCode: string;
  contract: unknown;
  evidence?: unknown;
}

export interface InteropSuiteSummary {
  supportedTotal: number;
  supportedPassed: number;
  rejectedTotal: number;
  rejectedPassed: number;
  adversarialCheckVerdict: string;
  adversarialFindingsCount: number;
  adversarialGapScenarios: string[];
  failures: string[];
}

export function corpusDirectory(): string {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), 'corpus');
}

export function runMarketSpecInteropDemo(): InteropSuiteSummary {
  const corpusDir = corpusDirectory();
  const supported = JSON.parse(
    readFileSync(path.join(corpusDir, 'supported.json'), 'utf8'),
  ) as { cases: SupportedCorpusCase[] };
  const rejected = JSON.parse(
    readFileSync(path.join(corpusDir, 'rejected.json'), 'utf8'),
  ) as { cases: RejectedCorpusCase[] };

  const failures: string[] = [];
  let supportedPassed = 0;
  let rejectedPassed = 0;
  let adversarialTarget = undefined as
    ReturnType<typeof adaptMarketSpecContract> | undefined;

  for (const item of supported.cases) {
    try {
      const adaptedContract = adaptMarketSpecContract(item.contract);
      if (adaptedContract.claimSpec.id === 'golden:strict-equality') {
        adversarialTarget = adaptedContract;
      }
      if (
        item.expectedMarketSpec.contract_hash !== undefined &&
        adaptedContract.sourceDigest !== item.expectedMarketSpec.contract_hash
      ) {
        failures.push(
          `${item.id}: contract_hash mismatch (expected ${item.expectedMarketSpec.contract_hash}, got ${adaptedContract.sourceDigest})`,
        );
        continue;
      }
      const prov = validateProvenanceManifest(
        adaptedContract.claimSpec,
        adaptedContract.provenanceManifest,
      );
      if (!prov.strictValid) {
        failures.push(
          `${item.id}: provenance strict validation failed (${prov.issues.map((i) => i.message).join('; ')})`,
        );
        continue;
      }
      const adaptedEvidence = adaptMarketSpecEvidence(
        adaptedContract,
        item.evidence,
        adaptedContract.claimSpec,
      );
      if (
        item.expectedMarketSpec.evidence_hash !== undefined &&
        adaptedEvidence.evidenceDigest !== item.expectedMarketSpec.evidence_hash
      ) {
        failures.push(
          `${item.id}: evidence_hash mismatch (expected ${item.expectedMarketSpec.evidence_hash}, got ${adaptedEvidence.evidenceDigest})`,
        );
        continue;
      }
      const { resolution, comparison } = verifyMarketSpecEquivalence(
        adaptedContract,
        adaptedEvidence,
        item.expectedMarketSpec.status,
        item.expectedMarketSpec.reason,
      );
      if (!comparison.equivalent) {
        failures.push(`${item.id}: ${comparison.failures.join('; ')}`);
        continue;
      }
      if (resolution.status !== item.expectedClaimLintStatus) {
        failures.push(
          `${item.id}: expected ClaimLint status ${item.expectedClaimLintStatus}, got ${resolution.status}`,
        );
        continue;
      }
      supportedPassed += 1;
    } catch (error) {
      failures.push(
        `${item.id}: unexpected error ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  for (const item of rejected.cases) {
    try {
      const adaptedContract = adaptMarketSpecContract(item.contract);
      if (item.stage === 'contract') {
        failures.push(
          `${item.id}: expected contract rejection ${item.expectedErrorCode}, but succeeded`,
        );
        continue;
      }
      adaptMarketSpecEvidence(
        adaptedContract,
        item.evidence ?? [],
        adaptedContract.claimSpec,
      );
      failures.push(
        `${item.id}: expected evidence rejection ${item.expectedErrorCode}, but succeeded`,
      );
    } catch (error) {
      if (!(error instanceof MarketSpecAdapterError)) {
        failures.push(
          `${item.id}: expected MarketSpecAdapterError, got ${String(error)}`,
        );
        continue;
      }
      if (error.code !== item.expectedErrorCode) {
        failures.push(
          `${item.id}: expected error code ${item.expectedErrorCode}, got ${error.code}`,
        );
        continue;
      }
      rejectedPassed += 1;
    }
  }

  const checkReport = adversarialTarget
    ? runAdversarialInteropCheck(adversarialTarget, 50, 18472941)
    : undefined;
  if (!checkReport) {
    failures.push(
      'Missing golden-strict-equality target for adversarial interop demo',
    );
  }

  const adversarialGapScenarios = (checkReport?.findings ?? [])
    .map((finding) => finding.scenarioId)
    .filter((id): id is string => id !== undefined);

  return {
    supportedTotal: supported.cases.length,
    supportedPassed,
    rejectedTotal: rejected.cases.length,
    rejectedPassed,
    adversarialCheckVerdict: checkReport?.verdict ?? 'MISSING',
    adversarialFindingsCount: checkReport?.findings.length ?? 0,
    adversarialGapScenarios,
    failures,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const summary = runMarketSpecInteropDemo();
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  if (summary.failures.length > 0) {
    process.exitCode = 1;
  }
}

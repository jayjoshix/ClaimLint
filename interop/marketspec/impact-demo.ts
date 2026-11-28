import { pathToFileURL } from 'node:url';
import {
  analyzeImpact,
  replayImpactWitness,
  type ImpactAnalysisReport,
  type ProvenanceBindingPair,
} from '../../src/impact.js';
import { adaptMarketSpecContract } from './adapter.js';

export interface MarketSpecImpactCaseResult {
  name: string;
  beforeContractDigest: string;
  afterContractDigest: string;
  status: ImpactAnalysisReport['status'];
  primaryImpact?: string;
  relevantClaimPaths: string[];
  attributedBindings: ProvenanceBindingPair[];
  replayStatus?: string;
}

export interface MarketSpecImpactDemoSummary {
  cases: MarketSpecImpactCaseResult[];
  failures: string[];
}

function makeContract(overrides: {
  eventId: string;
  tieBehavior: 'yes' | 'no';
  revisionPolicy: 'latest' | 'final_only';
}) {
  return {
    schema_version: '0.1',
    market_id: 'impact-demo',
    event_id: overrides.eventId,
    predicate: { operator: 'above', threshold: '100.00' },
    window: {
      start: '2026-09-19T00:00:00Z',
      end: '2026-09-20T00:00:00Z',
      timezone: 'UTC',
    },
    source: { id: 'official-feed', field: 'value' },
    aggregation: 'last',
    sampling: 'all',
    revision_policy: overrides.revisionPolicy,
    tie_behavior: overrides.tieBehavior,
    fallback: 'unknown',
    outcomes: {
      yes: 'YES',
      no: 'NO',
      unknown: 'UNKNOWN',
      invalid: 'INVALID',
    },
  };
}

export function runMarketSpecImpactDemo(): MarketSpecImpactDemoSummary {
  const failures: string[] = [];
  const cases: MarketSpecImpactCaseResult[] = [];

  const scenarios: Array<{
    name: string;
    before: ReturnType<typeof makeContract>;
    after: ReturnType<typeof makeContract>;
    expectedPrimaryImpact: string;
    expectedRelevantPath: string;
  }> = [
    {
      name: 'tie-behavior-amendment',
      before: makeContract({
        eventId: 'settlement-rule',
        tieBehavior: 'no',
        revisionPolicy: 'final_only',
      }),
      after: makeContract({
        eventId: 'settlement-rule',
        tieBehavior: 'yes',
        revisionPolicy: 'final_only',
      }),
      expectedPrimaryImpact: 'OUTCOME_FLIP',
      expectedRelevantPath: '/condition/comparator',
    },
    {
      name: 'revision-policy-amendment',
      before: makeContract({
        eventId: 'settlement-rule',
        tieBehavior: 'no',
        revisionPolicy: 'latest',
      }),
      after: makeContract({
        eventId: 'settlement-rule',
        tieBehavior: 'no',
        revisionPolicy: 'final_only',
      }),
      expectedPrimaryImpact: 'TERMINALITY_CHANGE',
      expectedRelevantPath: '/policies/provisional',
    },
  ];

  for (const scenario of scenarios) {
    const oldAdapted = adaptMarketSpecContract(scenario.before);
    const newAdapted = adaptMarketSpecContract(scenario.after);

    const analysis = analyzeImpact(oldAdapted.claimSpec, newAdapted.claimSpec, {
      oldProvenance: oldAdapted.provenanceManifest,
      newProvenance: newAdapted.provenanceManifest,
      stateful: true,
    });

    if (analysis.status !== 'DIFFERENCE_FOUND' || !analysis.witness) {
      failures.push(
        `${scenario.name}: expected DIFFERENCE_FOUND, got ${analysis.status}`,
      );
      cases.push({
        name: scenario.name,
        beforeContractDigest: oldAdapted.sourceDigest,
        afterContractDigest: newAdapted.sourceDigest,
        status: analysis.status,
        relevantClaimPaths: [],
        attributedBindings: [],
      });
      continue;
    }

    if (analysis.witness.primaryImpact !== scenario.expectedPrimaryImpact) {
      failures.push(
        `${scenario.name}: expected primaryImpact=${scenario.expectedPrimaryImpact}, got ${analysis.witness.primaryImpact}`,
      );
    }

    const relevantPaths =
      analysis.witness.deltaReduction.relevantForThisWitness.map(
        (item) => item.path,
      );
    if (!relevantPaths.includes(scenario.expectedRelevantPath)) {
      failures.push(
        `${scenario.name}: expected relevantForThisWitness to include ${scenario.expectedRelevantPath}, got ${JSON.stringify(relevantPaths)}`,
      );
    }

    const replay = replayImpactWitness(
      analysis.witness,
      oldAdapted.claimSpec,
      newAdapted.claimSpec,
    );
    if (!replay.valid || replay.status !== 'REPLAY_CONFIRMED') {
      failures.push(
        `${scenario.name}: witness replay failed (${replay.failures.join('; ')})`,
      );
    }

    cases.push({
      name: scenario.name,
      beforeContractDigest: oldAdapted.sourceDigest,
      afterContractDigest: newAdapted.sourceDigest,
      status: analysis.status,
      primaryImpact: analysis.witness.primaryImpact,
      relevantClaimPaths: relevantPaths,
      attributedBindings: analysis.witness.provenanceAttribution ?? [],
      replayStatus: replay.status,
    });
  }

  return { cases, failures };
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const summary = runMarketSpecImpactDemo();
  console.log(JSON.stringify(summary, null, 2));
  if (summary.failures.length > 0) {
    process.exitCode = 1;
  }
}

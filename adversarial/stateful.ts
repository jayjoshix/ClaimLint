import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { canonicalJson, lexical } from '../src/canonical.js';
import { digestResolutionResult } from '../src/identity.js';
import {
  type ClaimSpecV1,
  type EvaluationContext,
  type EvidenceObservation,
  type EvidenceSet,
  type ResolutionResult,
  type ResolutionStatus,
  type WorldEvent,
} from '../src/model.js';
import { resolve } from '../src/resolver.js';
import { validateClaim } from '../src/validation.js';

export const DEFAULT_STATEFUL_SEED = 20261127;
export const DEFAULT_CI_LIFECYCLE_RUNS = 400;
export const DEFAULT_DEEP_LIFECYCLE_RUNS = 5000;

export const MAX_COMMANDS_PER_LIFECYCLE = 12;
export const MAX_SOURCES = 3;
export const MAX_OBSERVATIONS = 20;
export const MAX_EVENTS = 8;

export type InvariantId =
  | 'LIFECYCLE_DETERMINISM'
  | 'TERMINAL_FINALITY'
  | 'AUTHORITY_STABILITY'
  | 'LATE_EVIDENCE_NON_RETROACTIVITY'
  | 'PUBLICATION_AVAILABILITY_SEPARATION'
  | 'REVISION_SUPERSESSION'
  | 'DUPLICATE_IDEMPOTENCE'
  | 'ORDER_INVARIANCE'
  | 'VALID_REPLACEMENT_ONLY'
  | 'PENDING_PROGRESS'
  | 'REVIEW_NON_AUTOMATION';

export interface InvariantDescriptor {
  id: InvariantId;
  code: string;
  title: string;
  scope: string;
  preconditions: string;
  assertion: string;
  exclusions: string;
}

export const LIFECYCLE_INVARIANTS: readonly InvariantDescriptor[] = [
  {
    id: 'LIFECYCLE_DETERMINISM',
    code: 'LC-01',
    title: 'Lifecycle Determinism',
    scope: 'All valid ClaimSpecV1 lifecycle transitions',
    preconditions: 'Any generated EvidenceSet and EvaluationContext.',
    assertion:
      'Repeating resolve() with cloned inputs produces identical canonicalJson and semantic digest.',
    exclusions: 'None.',
  },
  {
    id: 'TERMINAL_FINALITY',
    code: 'LC-02',
    title: 'Terminal Finality Under Fixed Cutoff',
    scope:
      'Specs with corrections = freezeAtDetermination or latestUntilSettlement',
    preconditions:
      'Resolution was previously terminal (YES/NO) at decisionAt >= cutoff, and all subsequent arrivals have availableAt > cutoff.',
    assertion:
      'Appending post-cutoff evidence and advancing asOf never alters the terminal semantic digest.',
    exclusions:
      'Specs with corrections unset (floating decisionAt cutoff) or corrections = review.',
  },
  {
    id: 'AUTHORITY_STABILITY',
    code: 'LC-03',
    title: 'Authoritative Primary Stability',
    scope: 'Specs with sourceConflict = precedence',
    preconditions:
      'A final, matching, on-time primary observation resolved terminal S without primary revisions, primary outages, or primary structural events.',
    assertion:
      'Adding lower-priority secondary observations or secondary/backup events cannot change status or payout away from S.',
    exclusions:
      'Primary revisions, primary outages, primary structural contingencies, or sourceConflict = review.',
  },
  {
    id: 'LATE_EVIDENCE_NON_RETROACTIVITY',
    code: 'LC-04',
    title: 'Late Evidence Non-Retroactivity',
    scope: 'All valid ClaimSpecV1 lifecycle states',
    preconditions:
      'A prior checkpoint (evidence E1, context C1) was evaluated before adding later evidence with availableAt > cutoff(C1).',
    assertion:
      'Re-evaluating historical context C1 with later evidence included preserves the prior semantic digest.',
    exclusions:
      'Unfrozen contexts where newly appended evidence has availableAt <= decisionAt(C1).',
  },
  {
    id: 'PUBLICATION_AVAILABILITY_SEPARATION',
    code: 'LC-05',
    title: 'Publication vs Availability Separation',
    scope: 'All valid ClaimSpecV1 lifecycle states',
    preconditions:
      'Evidence buffer contains observations published by publicationDeadline whose availableAt exceeds the current cutoff.',
    assertion:
      'Resolution with those unretrieved observations equals resolution without them.',
    exclusions: 'Observations whose availableAt <= cutoff.',
  },
  {
    id: 'REVISION_SUPERSESSION',
    code: 'LC-06',
    title: 'Revision Supersession Under Aliases',
    scope:
      'Specs with corrections = freezeAtDetermination or latestUntilSettlement',
    preconditions:
      'A valid pre-cutoff revision supersedes a final parent observation without evidence integrity errors.',
    assertion:
      'Appending a duplicate or distinct-ingestion-ID alias of the superseded parent does not change the semantic digest or resurrect a conflict.',
    exclusions:
      'Malformed revision chains, corrections = review, or provisional child under finalOnly.',
  },
  {
    id: 'DUPLICATE_IDEMPOTENCE',
    code: 'LC-07',
    title: 'Duplicate Observation and Event Idempotence',
    scope: 'All valid ClaimSpecV1 lifecycle states',
    preconditions: 'At least one observation or event exists in EvidenceSet.',
    assertion:
      'Appending an exact deep copy of an existing observation or event preserves full canonical ResolutionResult.',
    exclusions: 'None.',
  },
  {
    id: 'ORDER_INVARIANCE',
    code: 'LC-08',
    title: 'Evidence Permutation Invariance',
    scope: 'All valid ClaimSpecV1 lifecycle states',
    preconditions: 'Current EvidenceSet contains observations or events.',
    assertion:
      'Reversing/permuting evidence.observations and evidence.events preserves full canonical ResolutionResult.',
    exclusions:
      'Lifecycle command execution order itself (which models append-only time progression).',
  },
  {
    id: 'VALID_REPLACEMENT_ONLY',
    code: 'LC-09',
    title: 'Valid Replacement Activation Only',
    scope: 'Specs with declared replacement source (backup replaces primary)',
    preconditions:
      'A backup observation exists, and either primary has no cutoff-visible sourceOutage/sourceReplacement event or policies.sourceReplacement !== fallback.',
    assertion:
      'The backup observation ID never appears in result.evidenceUsed.',
    exclusions:
      'States where primary has a visible outage/replacement event and sourceReplacement = fallback.',
  },
  {
    id: 'PENDING_PROGRESS',
    code: 'LC-10',
    title: 'Pending Eligibility & Explainable Progress',
    scope: 'All valid ClaimSpecV1 lifecycle states',
    preconditions:
      'Evaluation time advances from before settlementAt to at/after settlementAt.',
    assertion:
      'Before settlementAt, status must be PENDING; transition from PENDING to terminal requires decisionAt >= settlementAt and an admissible observation or terminal fallback/contingency policy.',
    exclusions: 'None.',
  },
  {
    id: 'REVIEW_NON_AUTOMATION',
    code: 'LC-11',
    title: 'Review Route Non-Automation',
    scope:
      'Specs with dispute process and corrections = freezeAtDetermination or latestUntilSettlement',
    preconditions:
      'Resolution at decisionAt >= cutoff was REVIEW_REQUIRED, and subsequent arrivals have availableAt > cutoff.',
    assertion:
      'Appending post-cutoff evidence never automatically turns REVIEW_REQUIRED into YES or NO.',
    exclusions:
      'Pre-cutoff evidence arrivals (before cutoff freezes) or unfrozen correction policies.',
  },
];

export const TIME_SLOTS = [
  '2027-01-01T00:00:00Z', // 0: observationStart (premature)
  '2027-03-01T00:00:00Z', // 1: inside observation period
  '2027-04-01T00:00:00Z', // 2: observationEnd (earliest valid publication)
  '2027-05-01T00:00:00Z', // 3: publicationDeadline (inclusive)
  '2027-05-01T00:00:01Z', // 4: publicationDeadline + 1s (late)
  '2027-05-10T00:00:00Z', // 5: determinationAt (freezeAtDetermination cutoff)
  '2027-05-10T00:00:01Z', // 6: determinationAt + 1s
  '2027-05-15T00:00:00Z', // 7: settlementAt (eligibility & latestUntilSettlement cutoff)
  '2027-05-15T00:00:01Z', // 8: settlementAt + 1s
  '2027-06-01T00:00:00Z', // 9: farFuture
] as const;

export type PolicyProfile = {
  corrections: 'freezeAtDetermination' | 'latestUntilSettlement' | 'review';
  sourceConflict: 'precedence' | 'review';
  latePublication: 'reject' | 'acceptUntilDetermination' | 'review';
  sourceReplacement: 'fallback' | 'review';
  provisional: 'finalOnly' | 'accept';
  missingData: 'review' | 'no' | undefined;
};

export function makeLifecycleSpec(profile: PolicyProfile): ClaimSpecV1 {
  return {
    schemaVersion: '1.0',
    id: 'lifecycle-claim',
    title: 'Stateful Lifecycle Claim > 100 USD_million',
    reference: {
      entityId: 'acme',
      entityName: 'Acme Corp',
      metricId: 'revenue',
      metricName: 'Quarterly Revenue',
      metricDefinition: 'Net revenue in USD millions',
      definitionId: 'rev-v1',
      unit: 'USD_million',
      reportingPeriod: {
        id: '2027-Q1',
        start: TIME_SLOTS[0],
        end: TIME_SLOTS[2],
        calendar: 'acme-fiscal',
      },
    },
    condition: { comparator: '>', strike: '100' },
    sources: [
      { id: 'primary', name: 'Primary', priority: 1 },
      { id: 'secondary', name: 'Secondary', priority: 2 },
      { id: 'backup', name: 'Backup', priority: 3, replaces: 'primary' },
    ],
    timing: {
      observationStart: TIME_SLOTS[0],
      observationEnd: TIME_SLOTS[2],
      publicationDeadline: TIME_SLOTS[3],
      determinationAt: TIME_SLOTS[5],
      settlementAt: TIME_SLOTS[7],
    },
    policies: {
      ...(profile.missingData !== undefined
        ? { missingData: profile.missingData }
        : {}),
      latePublication: profile.latePublication,
      sourceConflict: profile.sourceConflict,
      corrections: profile.corrections,
      sourceReplacement: profile.sourceReplacement,
      provisional: profile.provisional,
      units: 'convertUSD',
      metricDiscontinuation: 'review',
      definitionDrift: 'review',
      calendarChange: 'review',
      corporateAction: 'review',
      dispute: {
        processId: 'lifecycle-dispute-v1',
        description: 'Lifecycle dispute review procedure.',
      },
    },
    payout: { currency: 'USD', yes: '1', no: '0' },
  };
}

export interface LifecycleCoverage {
  primaryOnly: boolean;
  fallback: boolean;
  replacement: boolean;
  outage: boolean;
  revision: boolean;
  duplicate: boolean;
  preFinalityCorrection: boolean;
  postFinalityCorrection: boolean;
  pubAvailSeparation: boolean;
  pending: boolean;
  reviewRequired: boolean;
  terminalYes: boolean;
  terminalNo: boolean;
  undefinedState: boolean;
  structuralEvent: boolean;
  malformedRevision: boolean;
  historicalAttempt: boolean;
}

export function emptyCoverage(): LifecycleCoverage {
  return {
    primaryOnly: false,
    fallback: false,
    replacement: false,
    outage: false,
    revision: false,
    duplicate: false,
    preFinalityCorrection: false,
    postFinalityCorrection: false,
    pubAvailSeparation: false,
    pending: false,
    reviewRequired: false,
    terminalYes: false,
    terminalNo: false,
    undefinedState: false,
    structuralEvent: false,
    malformedRevision: false,
    historicalAttempt: false,
  };
}

export function mergeCoverage(
  target: LifecycleCoverage,
  source: LifecycleCoverage,
): void {
  for (const key of Object.keys(target) as (keyof LifecycleCoverage)[]) {
    if (source[key]) target[key] = true;
  }
}

export interface PendingObservation {
  observation: EvidenceObservation;
}

export interface LifecycleCheckpoint {
  evidence: EvidenceSet;
  context: EvaluationContext;
  result: ResolutionResult;
  semanticDigest: string;
  cutoffSlot: number;
  decisionSlot: number;
}

export interface LifecycleModelState {
  spec: ClaimSpecV1;
  profile: PolicyProfile;
  slot: number;
  nextId: number;
  observations: EvidenceObservation[];
  events: WorldEvent[];
  pendingAvailability: PendingObservation[];
  recordedCommands: string[];
  checkpoints: LifecycleCheckpoint[];
  terminalFrozenCheckpoint?: {
    semanticDigest: string;
    cutoffSlot: number;
  };
  reviewFrozenCheckpoint?: {
    semanticDigest: string;
    cutoffSlot: number;
  };
  primaryAuthorityStable?: {
    status: ResolutionStatus;
    payoutAmount: string;
  };
  primaryDisrupted: boolean;
  primaryRevised: boolean;
  sawPending: boolean;
  malformedInjected: boolean;
  coverage: LifecycleCoverage;
  onCheckpoint?: (cp: LifecycleCheckpointEmission) => void;
}

export interface LifecycleCheckpointEmission {
  spec: ClaimSpecV1;
  evidence: EvidenceSet;
  context: EvaluationContext;
  result: ResolutionResult;
  semanticDigest: string;
  checkpointTags: string[];
  commands: string[];
}

export interface LifecycleSystem {
  spec: ClaimSpecV1;
  lastResult?: ResolutionResult;
}

export function cutoffSlotFor(profile: PolicyProfile): number {
  return profile.corrections === 'freezeAtDetermination' ? 5 : 7;
}

function slotIndex(timestamp: string): number {
  const index = TIME_SLOTS.indexOf(timestamp as (typeof TIME_SLOTS)[number]);
  return index >= 0 ? index : 9;
}

function recordResultCoverage(
  model: LifecycleModelState,
  result: ResolutionResult,
): void {
  if (result.status === 'PENDING') model.coverage.pending = true;
  if (result.status === 'REVIEW_REQUIRED') model.coverage.reviewRequired = true;
  if (result.status === 'YES') model.coverage.terminalYes = true;
  if (result.status === 'NO') model.coverage.terminalNo = true;
  if (result.status === 'UNDEFINED') model.coverage.undefinedState = true;
}

function isSimpleValidPrimaryObs(
  model: LifecycleModelState,
  o: EvidenceObservation,
): boolean {
  return (
    o.sourceId === 'primary' &&
    o.status === 'final' &&
    o.revises === undefined &&
    slotIndex(o.publishedAt) >= 2 &&
    slotIndex(o.publishedAt) <= 3 &&
    slotIndex(o.availableAt) <= cutoffSlotFor(model.profile)
  );
}

function verifyStepInvariants(
  model: LifecycleModelState,
  system: LifecycleSystem,
  context: EvaluationContext,
  decisionSlot: number,
  isHistoricalAttempt: boolean,
): void {
  const evidence: EvidenceSet = {
    observations: [...model.observations],
    events: [...model.events],
  };
  const cutoffSlot = cutoffSlotFor(model.profile);

  // LC-01: LIFECYCLE_DETERMINISM
  const r1 = resolve(
    model.spec,
    structuredClone(evidence),
    structuredClone(context),
  );
  const r2 = resolve(
    model.spec,
    structuredClone(evidence),
    structuredClone(context),
  );
  if (
    canonicalJson(r1) !== canonicalJson(r2) ||
    digestResolutionResult(r1) !== digestResolutionResult(r2)
  ) {
    throw new Error(
      `[LIFECYCLE_DETERMINISM] Non-deterministic result for ${JSON.stringify(context)}`,
    );
  }
  system.lastResult = r1;
  recordResultCoverage(model, r1);
  const semDigest = digestResolutionResult(r1);

  // Check primary-only / fallback / replacement coverage
  const activeSourcesUsed = new Set(
    evidence.observations
      .filter((o) => r1.evidenceUsed.includes(o.id))
      .map((o) => o.sourceId),
  );
  if (activeSourcesUsed.has('primary') && activeSourcesUsed.size === 1) {
    model.coverage.primaryOnly = true;
  }
  if (activeSourcesUsed.has('secondary')) model.coverage.fallback = true;
  if (activeSourcesUsed.has('backup')) model.coverage.replacement = true;

  // LC-10: PENDING_PROGRESS
  if (decisionSlot < 7) {
    if (r1.status !== 'PENDING' || r1.terminal) {
      throw new Error(
        `[PENDING_PROGRESS] Expected PENDING before settlementAt (slot ${decisionSlot}), got ${r1.status}`,
      );
    }
    model.sawPending = true;
  } else {
    if (r1.status === 'PENDING') {
      throw new Error(
        `[PENDING_PROGRESS] Expected mature resolution at/after settlementAt (slot ${decisionSlot}), got PENDING`,
      );
    }
    if (model.sawPending && r1.terminal) {
      const hasEvidence = evidence.observations.length > 0;
      const hasTerminalPolicy =
        model.profile.missingData === 'no' ||
        r1.reasonCodes[0] === 'CONTINGENCY_OUTCOME';
      if (!hasEvidence && !hasTerminalPolicy) {
        throw new Error(
          `[PENDING_PROGRESS] Terminal outcome ${r1.status} without evidence or terminal policy`,
        );
      }
    }
  }

  // Provisional admissibility under finalOnly: pure provisional evidence must never settle CONDITION_EVALUATED
  if (
    model.profile.provisional === 'finalOnly' &&
    evidence.observations.length > 0 &&
    evidence.observations.every((o) => o.status === 'provisional') &&
    r1.reasonCodes[0] === 'CONDITION_EVALUATED'
  ) {
    throw new Error(
      `[AUTHORITY_STABILITY] Provisional-only evidence reached CONDITION_EVALUATED (${r1.status}) under provisional=finalOnly`,
    );
  }

  // LC-07: DUPLICATE_IDEMPOTENCE
  if (evidence.observations.length > 0 || evidence.events.length > 0) {
    const dupEvidence: EvidenceSet = {
      observations: evidence.observations.length
        ? [...evidence.observations, structuredClone(evidence.observations[0]!)]
        : [],
      events: evidence.events.length
        ? [...evidence.events, structuredClone(evidence.events[0]!)]
        : [],
    };
    const rDup = resolve(model.spec, dupEvidence, context);
    if (canonicalJson(rDup) !== canonicalJson(r1)) {
      throw new Error(
        `[DUPLICATE_IDEMPOTENCE] Exact duplicate changed resolution from ${r1.status} to ${rDup.status}`,
      );
    }
  }

  // LC-08: ORDER_INVARIANCE
  if (evidence.observations.length > 1 || evidence.events.length > 1) {
    const revEvidence: EvidenceSet = {
      observations: [...evidence.observations].reverse(),
      events: [...evidence.events].reverse(),
    };
    const rRev = resolve(model.spec, revEvidence, context);
    if (canonicalJson(rRev) !== canonicalJson(r1)) {
      throw new Error(
        `[ORDER_INVARIANCE] Permuted evidence changed resolution from ${r1.status} to ${rRev.status}`,
      );
    }
  }

  // LC-05: PUBLICATION_AVAILABILITY_SEPARATION
  const unretrieved = model.pendingAvailability.filter(
    (p) => slotIndex(p.observation.publishedAt) <= 3,
  );
  if (unretrieved.length > 0) {
    const withDelayed: EvidenceSet = {
      observations: [
        ...evidence.observations,
        ...unretrieved.map((p) => ({
          ...p.observation,
          availableAt:
            TIME_SLOTS[Math.max(cutoffSlot + 1, model.slot)] ?? TIME_SLOTS[9],
        })),
      ],
      events: evidence.events,
    };
    const rDelayed = resolve(model.spec, withDelayed, context);
    if (digestResolutionResult(rDelayed) !== semDigest) {
      throw new Error(
        `[PUBLICATION_AVAILABILITY_SEPARATION] Observation with availableAt after cutoff altered decision (${r1.status} -> ${rDelayed.status})`,
      );
    }
    model.coverage.pubAvailSeparation = true;
  }

  // LC-09: VALID_REPLACEMENT_ONLY
  const hasVisiblePrimaryReplacementTrigger = evidence.events.some(
    (e) =>
      e.sourceId === 'primary' &&
      (e.type === 'sourceOutage' || e.type === 'sourceReplacement') &&
      slotIndex(e.occurredAt) <= cutoffSlot &&
      slotIndex(e.availableAt) <= cutoffSlot,
  );
  const backupIds = new Set(
    evidence.observations
      .filter((o) => o.sourceId === 'backup')
      .map((o) => o.id),
  );
  if (
    backupIds.size > 0 &&
    (!hasVisiblePrimaryReplacementTrigger ||
      model.profile.sourceReplacement !== 'fallback')
  ) {
    for (const usedId of r1.evidenceUsed) {
      if (backupIds.has(usedId)) {
        throw new Error(
          `[VALID_REPLACEMENT_ONLY] Backup observation ${usedId} used without eligible replacement trigger and fallback policy`,
        );
      }
    }
  }

  // LC-02 & LC-11: TERMINAL_FINALITY & REVIEW_NON_AUTOMATION (when evaluated at current time >= max(cutoffSlot, 7))
  if (!isHistoricalAttempt && decisionSlot >= Math.max(cutoffSlot, 7)) {
    if (
      (model.profile.corrections === 'freezeAtDetermination' ||
        model.profile.corrections === 'latestUntilSettlement') &&
      !model.malformedInjected
    ) {
      // Only enforce freeze once logical clock is strictly past cutoff (or arrivals since checkpoint are all post-cutoff)
      if (model.terminalFrozenCheckpoint) {
        if (semDigest !== model.terminalFrozenCheckpoint.semanticDigest) {
          throw new Error(
            `[TERMINAL_FINALITY] Terminal decision changed after cutoff (slot ${cutoffSlot}): expected ${model.terminalFrozenCheckpoint.semanticDigest}, got ${semDigest} (${r1.status})`,
          );
        }
      } else if (r1.terminal && model.slot > cutoffSlot) {
        model.terminalFrozenCheckpoint = {
          semanticDigest: semDigest,
          cutoffSlot,
        };
      }

      if (model.reviewFrozenCheckpoint) {
        if (r1.status === 'YES' || r1.status === 'NO') {
          throw new Error(
            `[REVIEW_NON_AUTOMATION] REVIEW_REQUIRED silently became ${r1.status} after cutoff`,
          );
        }
      } else if (r1.status === 'REVIEW_REQUIRED' && model.slot > cutoffSlot) {
        model.reviewFrozenCheckpoint = {
          semanticDigest: semDigest,
          cutoffSlot,
        };
      }
    }
  }

  // LC-03: AUTHORITY_STABILITY
  if (
    !isHistoricalAttempt &&
    decisionSlot >= 7 &&
    model.profile.sourceConflict === 'precedence' &&
    !model.primaryDisrupted &&
    !model.primaryRevised &&
    !model.malformedInjected
  ) {
    const simplePrimaries = evidence.observations.filter((o) =>
      isSimpleValidPrimaryObs(model, o),
    );
    const hasNoPrimaryEvents = !evidence.events.some(
      (e) =>
        e.sourceId === 'primary' &&
        slotIndex(e.availableAt) <= cutoffSlot &&
        (e.type === 'sourceOutage' ||
          e.type === 'sourceReplacement' ||
          slotIndex(e.occurredAt) <= 2),
    );
    if (simplePrimaries.length === 1 && hasNoPrimaryEvents) {
      const soloPrimary = resolve(
        model.spec,
        { observations: simplePrimaries, events: [] },
        context,
      );
      if (soloPrimary.terminal && soloPrimary.payout) {
        if (
          r1.status !== soloPrimary.status ||
          r1.payout?.amount !== soloPrimary.payout.amount ||
          canonicalJson(r1.evidenceUsed) !==
            canonicalJson(soloPrimary.evidenceUsed)
        ) {
          throw new Error(
            `[AUTHORITY_STABILITY] Authoritative primary displaced or polluted (${soloPrimary.status}/${JSON.stringify(soloPrimary.evidenceUsed)} -> ${r1.status}/${JSON.stringify(r1.evidenceUsed)})`,
          );
        }
      }
      if (r1.terminal && r1.payout) {
        if (model.primaryAuthorityStable) {
          if (
            r1.status !== model.primaryAuthorityStable.status ||
            r1.payout.amount !== model.primaryAuthorityStable.payoutAmount
          ) {
            throw new Error(
              `[AUTHORITY_STABILITY] Authoritative primary displaced (${model.primaryAuthorityStable.status} -> ${r1.status})`,
            );
          }
        } else {
          model.primaryAuthorityStable = {
            status: r1.status,
            payoutAmount: r1.payout.amount,
          };
        }
      }
    }
  }

  // LC-04: LATE_EVIDENCE_NON_RETROACTIVITY against earlier checkpoints
  for (const cp of model.checkpoints) {
    const newItemsAfterCp = [
      ...evidence.observations.slice(cp.evidence.observations.length),
      ...evidence.events.slice(cp.evidence.events.length),
    ];
    if (
      newItemsAfterCp.length > 0 &&
      newItemsAfterCp.every(
        (item) => slotIndex(item.availableAt) > cp.cutoffSlot,
      )
    ) {
      const replayed = resolve(model.spec, evidence, cp.context);
      if (digestResolutionResult(replayed) !== cp.semanticDigest) {
        throw new Error(
          `[LATE_EVIDENCE_NON_RETROACTIVITY] Later evidence altered historical decision at ${cp.context.asOf} (${cp.result.status} -> ${replayed.status})`,
        );
      }
    }
  }

  // Also enforce acceptUntilDetermination publication cap across cutoffs
  if (
    !isHistoricalAttempt &&
    decisionSlot >= 7 &&
    model.profile.latePublication === 'acceptUntilDetermination'
  ) {
    for (const o of evidence.observations) {
      if (
        slotIndex(o.publishedAt) > 5 &&
        r1.evidenceUsed.includes(o.id) &&
        r1.status !== 'UNDEFINED'
      ) {
        throw new Error(
          `[LATE_EVIDENCE_NON_RETROACTIVITY] Observation ${o.id} published after determinationAt used under acceptUntilDetermination`,
        );
      }
    }
  }

  // LC-06: REVISION_SUPERSESSION
  if (
    !isHistoricalAttempt &&
    decisionSlot >= 7 &&
    !model.malformedInjected &&
    (model.profile.corrections === 'freezeAtDetermination' ||
      model.profile.corrections === 'latestUntilSettlement')
  ) {
    const eligiblePreCutoffRevs = evidence.observations.filter((o) => {
      if (!o.revises || o.status !== 'final') return false;
      const parent = evidence.observations.find((p) => p.id === o.revises);
      if (!parent || parent.sourceId !== o.sourceId) return false;
      return (
        slotIndex(o.publishedAt) <= 3 &&
        slotIndex(o.availableAt) <= cutoffSlot &&
        slotIndex(parent.publishedAt) <= 3 &&
        slotIndex(parent.availableAt) <= cutoffSlot &&
        !evidence.events.some(
          (e) =>
            e.sourceId === o.sourceId && slotIndex(e.availableAt) <= cutoffSlot,
        )
      );
    });
    const singleHeadRevs = eligiblePreCutoffRevs.filter((rev) => {
      const sameSourceCutoffObs = evidence.observations.filter(
        (o) =>
          o.sourceId === rev.sourceId &&
          slotIndex(o.publishedAt) <= 3 &&
          slotIndex(o.availableAt) <= cutoffSlot &&
          (model.profile.provisional !== 'finalOnly' || o.status === 'final'),
      );
      const supersededOnSource = new Set(
        sameSourceCutoffObs
          .map((o) => o.revises)
          .filter((id): id is string => id !== undefined),
      );
      const headsOnSource = sameSourceCutoffObs.filter(
        (o) => !supersededOnSource.has(o.id),
      );
      return headsOnSource.length === 1;
    });
    if (
      singleHeadRevs.length > 0 &&
      r1.reasonCodes[0] === 'SAME_SOURCE_CONFLICT'
    ) {
      throw new Error(
        `[REVISION_SUPERSESSION] Single-head coherent revision chain produced SAME_SOURCE_CONFLICT`,
      );
    }
    if (r1.terminal) {
      for (const rev of eligiblePreCutoffRevs) {
        if (!r1.evidenceUsed.includes(rev.id)) continue;
        const parent = evidence.observations.find((p) => p.id === rev.revises);
        if (parent && parent.status === 'final') {
          const aliasEvidence: EvidenceSet = {
            observations: [
              ...evidence.observations,
              { ...structuredClone(parent), id: `${parent.id}-alias-probe` },
            ],
            events: evidence.events,
          };
          const rAlias = resolve(model.spec, aliasEvidence, context);
          if (digestResolutionResult(rAlias) !== semDigest) {
            throw new Error(
              `[REVISION_SUPERSESSION] Alias of superseded observation ${parent.id} changed ${r1.status} to ${rAlias.status} (${rAlias.reasonCodes.join(',')})`,
            );
          }
        }
      }
    }
  }

  // Record checkpoint (only store when evidence grew or first evaluation at this context)
  if (!isHistoricalAttempt && model.checkpoints.length < 6) {
    model.checkpoints.push({
      evidence: structuredClone(evidence),
      context: structuredClone(context),
      result: r1,
      semanticDigest: semDigest,
      cutoffSlot:
        model.profile.corrections === 'freezeAtDetermination'
          ? 5
          : model.profile.corrections === 'latestUntilSettlement'
            ? 7
            : decisionSlot,
      decisionSlot,
    });
  }

  if (model.onCheckpoint) {
    const tags: string[] = [];
    if (decisionSlot < 2) tags.push('beforePublication');
    if (decisionSlot < 5) tags.push('beforeDetermination');
    if (decisionSlot >= 5) tags.push('afterDetermination');
    if (isHistoricalAttempt) tags.push('settlementAttempt');
    if (evidence.observations.length > 0 && decisionSlot >= 2) {
      tags.push('afterPublication');
    }
    if (model.coverage.pubAvailSeparation && decisionSlot >= 5) {
      tags.push('afterDelayedAvailability');
    }
    if (evidence.observations.some((o) => o.revises !== undefined)) {
      tags.push('afterRevision');
    }
    if (evidence.events.some((e) => e.type === 'sourceOutage')) {
      tags.push('afterOutage');
    }
    if (evidence.events.some((e) => e.type === 'sourceReplacement')) {
      tags.push('afterReplacement');
    }
    if (
      evidence.observations.some((o) => slotIndex(o.availableAt) > cutoffSlot)
    ) {
      tags.push('postFinalityCorrection');
    }
    if (tags.length === 0) tags.push('settlementAttempt');
    model.onCheckpoint({
      spec: model.spec,
      evidence: structuredClone(evidence),
      context: structuredClone(context),
      result: r1,
      semanticDigest: semDigest,
      checkpointTags: tags,
      commands: [...model.recordedCommands],
    });
  }
}

class AdvanceTimeCommand implements fc.Command<
  LifecycleModelState,
  LifecycleSystem
> {
  constructor(readonly delta: number) {}

  check(m: Readonly<LifecycleModelState>): boolean {
    return m.slot < TIME_SLOTS.length - 1;
  }

  run(m: LifecycleModelState, s: LifecycleSystem): void {
    m.slot = Math.min(TIME_SLOTS.length - 1, m.slot + this.delta);
    m.recordedCommands.push(`advanceTime(${TIME_SLOTS[m.slot]})`);
    verifyStepInvariants(m, s, { asOf: TIME_SLOTS[m.slot]! }, m.slot, false);
  }

  toString(): string {
    return `advanceTime(+${this.delta})`;
  }
}

class PublishObservationCommand implements fc.Command<
  LifecycleModelState,
  LifecycleSystem
> {
  constructor(
    readonly sourceRole: 'primary' | 'secondary' | 'backup',
    readonly value: string,
    readonly pubOffset: 'onTime' | 'lateAfterDeadline' | 'afterDetermination',
    readonly delayedAvailability: boolean,
    readonly provisional: boolean,
  ) {}

  check(m: Readonly<LifecycleModelState>): boolean {
    if (m.observations.length >= MAX_OBSERVATIONS) return false;
    if (m.slot < 2) return false; // Wait until observationEnd to publish mature observations
    return true;
  }

  run(m: LifecycleModelState, s: LifecycleSystem): void {
    const id = `obs-${m.nextId++}`;
    const pubSlot =
      this.pubOffset === 'onTime'
        ? Math.min(m.slot, 3)
        : this.pubOffset === 'lateAfterDeadline'
          ? Math.min(m.slot, 4)
          : Math.min(m.slot, 6);
    const actualPubSlot = Math.max(2, pubSlot);
    const availSlot = Math.max(actualPubSlot, m.slot);
    const observation: EvidenceObservation = {
      id,
      sourceId: this.sourceRole,
      entityId: 'acme',
      metricId: 'revenue',
      definitionId: 'rev-v1',
      value: this.value,
      unit: 'USD_million',
      reportingPeriod: { ...m.spec.reference.reportingPeriod },
      publishedAt: TIME_SLOTS[actualPubSlot]!,
      availableAt: TIME_SLOTS[availSlot]!,
      status: this.provisional ? 'provisional' : 'final',
      revisionId: `rev-${id}`,
    };

    if (this.delayedAvailability && m.pendingAvailability.length < 4) {
      m.pendingAvailability.push({ observation });
      m.coverage.pubAvailSeparation = true;
      m.recordedCommands.push(
        `publishDelayed(${id}, source=${this.sourceRole}, val=${this.value}, pub=${TIME_SLOTS[actualPubSlot]})`,
      );
    } else {
      m.observations.push(observation);
      if (
        this.sourceRole === 'primary' &&
        availSlot > cutoffSlotFor(m.profile)
      ) {
        m.coverage.postFinalityCorrection = true;
      }
      if (
        this.sourceRole === 'primary' &&
        availSlot <= cutoffSlotFor(m.profile) &&
        (this.provisional ||
          actualPubSlot > 3 ||
          m.observations.some((o) => o.sourceId === 'primary'))
      ) {
        m.primaryDisrupted = true;
      }
      m.recordedCommands.push(
        `publishObservation(${id}, source=${this.sourceRole}, val=${this.value}, pub=${TIME_SLOTS[actualPubSlot]}, avail=${TIME_SLOTS[availSlot]})`,
      );
    }

    verifyStepInvariants(m, s, { asOf: TIME_SLOTS[m.slot]! }, m.slot, false);
  }

  toString(): string {
    return `publish(${this.sourceRole}, ${this.value}, ${this.pubOffset}, delayed=${this.delayedAvailability}, prov=${this.provisional})`;
  }
}

class MakeObservationAvailableCommand implements fc.Command<
  LifecycleModelState,
  LifecycleSystem
> {
  constructor(readonly pickIndex: number) {}

  check(m: Readonly<LifecycleModelState>): boolean {
    return (
      m.pendingAvailability.length > 0 &&
      m.observations.length < MAX_OBSERVATIONS
    );
  }

  run(m: LifecycleModelState, s: LifecycleSystem): void {
    const idx = this.pickIndex % m.pendingAvailability.length;
    const [pending] = m.pendingAvailability.splice(idx, 1);
    if (!pending) return;
    const availSlot = Math.max(
      slotIndex(pending.observation.publishedAt),
      m.slot,
    );
    const released: EvidenceObservation = {
      ...pending.observation,
      availableAt: TIME_SLOTS[availSlot]!,
    };
    if (
      released.sourceId === 'primary' &&
      availSlot <= cutoffSlotFor(m.profile) &&
      (released.status === 'provisional' ||
        slotIndex(released.publishedAt) > 3 ||
        m.observations.some((o) => o.sourceId === 'primary'))
    ) {
      m.primaryDisrupted = true;
    }
    m.observations.push(released);
    m.coverage.pubAvailSeparation = true;
    m.recordedCommands.push(
      `makeAvailable(${released.id}, avail=${TIME_SLOTS[availSlot]})`,
    );
    verifyStepInvariants(m, s, { asOf: TIME_SLOTS[m.slot]! }, m.slot, false);
  }

  toString(): string {
    return `makeAvailable(${this.pickIndex})`;
  }
}

class PublishRevisionCommand implements fc.Command<
  LifecycleModelState,
  LifecycleSystem
> {
  constructor(
    readonly pickIndex: number,
    readonly value: string,
    readonly malformed: boolean,
  ) {}

  check(m: Readonly<LifecycleModelState>): boolean {
    return (
      m.observations.length > 0 &&
      m.observations.length < MAX_OBSERVATIONS &&
      m.slot >= 2
    );
  }

  run(m: LifecycleModelState, s: LifecycleSystem): void {
    const parent = m.observations[this.pickIndex % m.observations.length]!;
    const id = `obs-${m.nextId++}`;
    const parentPubSlot = slotIndex(parent.publishedAt);
    const parentAvailSlot = slotIndex(parent.availableAt);
    const cutoff = cutoffSlotFor(m.profile);

    if (this.malformed) {
      m.malformedInjected = true;
      m.coverage.malformedRevision = true;
      const badRev: EvidenceObservation = {
        ...parent,
        id,
        revises: 'missing-parent-id',
        value: this.value,
        publishedAt: TIME_SLOTS[Math.max(parentPubSlot, Math.min(m.slot, 3))]!,
        availableAt: TIME_SLOTS[Math.max(parentAvailSlot, m.slot)]!,
        revisionId: `rev-${id}`,
      };
      m.observations.push(badRev);
      m.recordedCommands.push(`publishMalformedRevision(${id})`);
    } else {
      const pubSlot =
        m.slot <= cutoff
          ? Math.max(parentPubSlot, Math.min(m.slot, 3))
          : Math.max(parentPubSlot, m.slot);
      const availSlot = Math.max(parentAvailSlot, pubSlot, m.slot);
      const rev: EvidenceObservation = {
        ...parent,
        id,
        revises: parent.id,
        value: this.value,
        publishedAt: TIME_SLOTS[pubSlot]!,
        availableAt: TIME_SLOTS[availSlot]!,
        status: 'final',
        revisionId: `rev-${id}`,
      };
      m.observations.push(rev);
      m.coverage.revision = true;
      if (availSlot <= cutoff) {
        m.coverage.preFinalityCorrection = true;
        if (parent.sourceId === 'primary') m.primaryRevised = true;
      } else {
        m.coverage.postFinalityCorrection = true;
      }
      m.recordedCommands.push(
        `publishRevision(${id} -> ${parent.id}, val=${this.value}, avail=${TIME_SLOTS[availSlot]})`,
      );
    }

    verifyStepInvariants(m, s, { asOf: TIME_SLOTS[m.slot]! }, m.slot, false);
  }

  toString(): string {
    return `publishRevision(${this.pickIndex}, ${this.value}, malformed=${this.malformed})`;
  }
}

class DuplicateObservationCommand implements fc.Command<
  LifecycleModelState,
  LifecycleSystem
> {
  constructor(
    readonly pickIndex: number,
    readonly newIngestionId: boolean,
  ) {}

  check(m: Readonly<LifecycleModelState>): boolean {
    return (
      m.observations.length > 0 && m.observations.length < MAX_OBSERVATIONS
    );
  }

  run(m: LifecycleModelState, s: LifecycleSystem): void {
    const target = m.observations[this.pickIndex % m.observations.length]!;
    const copy = structuredClone(target);
    if (this.newIngestionId) {
      copy.id = `alias-${m.nextId++}`;
      // Append-only arrivals after cutoff carry the current logical arrival timestamp.
      if (m.slot > cutoffSlotFor(m.profile)) {
        copy.availableAt = TIME_SLOTS[m.slot]!;
      }
    }
    m.observations.push(copy);
    m.coverage.duplicate = true;
    m.recordedCommands.push(
      `duplicateObservation(${target.id}, as=${copy.id})`,
    );
    verifyStepInvariants(m, s, { asOf: TIME_SLOTS[m.slot]! }, m.slot, false);
  }

  toString(): string {
    return `duplicate(${this.pickIndex}, newId=${this.newIngestionId})`;
  }
}

class SourceEventCommand implements fc.Command<
  LifecycleModelState,
  LifecycleSystem
> {
  constructor(
    readonly type: WorldEvent['type'],
    readonly sourceRole: 'primary' | 'secondary' | 'backup',
  ) {}

  check(m: Readonly<LifecycleModelState>): boolean {
    return m.events.length < MAX_EVENTS;
  }

  run(m: LifecycleModelState, s: LifecycleSystem): void {
    const id = `evt-${m.nextId++}`;
    const isStructural =
      this.type !== 'sourceOutage' && this.type !== 'sourceReplacement';
    const occSlot = isStructural ? Math.min(m.slot, 1) : m.slot;
    const availSlot = Math.max(occSlot, m.slot);
    const event: WorldEvent = {
      id,
      sourceId: this.sourceRole,
      entityId: 'acme',
      metricId: 'revenue',
      type: this.type,
      occurredAt: TIME_SLOTS[occSlot]!,
      availableAt: TIME_SLOTS[availSlot]!,
    };
    m.events.push(event);
    if (this.type === 'sourceOutage') m.coverage.outage = true;
    if (this.type === 'sourceReplacement') m.coverage.replacement = true;
    if (isStructural) m.coverage.structuralEvent = true;

    if (
      this.sourceRole === 'primary' &&
      availSlot <= cutoffSlotFor(m.profile)
    ) {
      m.primaryDisrupted = true;
    }

    m.recordedCommands.push(
      `worldEvent(${id}, type=${this.type}, source=${this.sourceRole}, avail=${TIME_SLOTS[availSlot]})`,
    );
    verifyStepInvariants(m, s, { asOf: TIME_SLOTS[m.slot]! }, m.slot, false);
  }

  toString(): string {
    return `event(${this.type}, ${this.sourceRole})`;
  }
}

class AttemptSettlementCommand implements fc.Command<
  LifecycleModelState,
  LifecycleSystem
> {
  constructor(readonly historicalSlot?: number) {}

  check(): boolean {
    return true;
  }

  run(m: LifecycleModelState, s: LifecycleSystem): void {
    const attemptSlot =
      this.historicalSlot !== undefined
        ? Math.min(this.historicalSlot, m.slot)
        : m.slot;
    const isHistorical = attemptSlot < m.slot;
    if (isHistorical) m.coverage.historicalAttempt = true;
    const context: EvaluationContext = isHistorical
      ? {
          asOf: TIME_SLOTS[m.slot]!,
          settlementAttemptAt: TIME_SLOTS[attemptSlot]!,
        }
      : { asOf: TIME_SLOTS[m.slot]! };
    m.recordedCommands.push(
      `attemptSettlement(asOf=${context.asOf}${context.settlementAttemptAt ? `, attempt=${context.settlementAttemptAt}` : ''})`,
    );
    verifyStepInvariants(m, s, context, attemptSlot, isHistorical);
  }

  toString(): string {
    return `attemptSettlement(${this.historicalSlot ?? 'current'})`;
  }
}

const profileArb: fc.Arbitrary<PolicyProfile> = fc.record({
  corrections: fc.constantFrom(
    'freezeAtDetermination' as const,
    'latestUntilSettlement' as const,
    'review' as const,
  ),
  sourceConflict: fc.constantFrom('precedence' as const, 'review' as const),
  latePublication: fc.constantFrom(
    'reject' as const,
    'acceptUntilDetermination' as const,
    'review' as const,
  ),
  sourceReplacement: fc.constantFrom('fallback' as const, 'review' as const),
  provisional: fc.constantFrom('finalOnly' as const, 'accept' as const),
  missingData: fc.constantFrom('review' as const, 'no' as const, undefined),
});

const advanceCmd = fc
  .constantFrom(1, 2, 2, 3)
  .map((delta) => new AdvanceTimeCommand(delta));
const publishCmd = fc
  .tuple(
    fc.constantFrom(
      'primary' as const,
      'secondary' as const,
      'backup' as const,
    ),
    fc.constantFrom('99', '100', '101', '105'),
    fc.constantFrom(
      'onTime' as const,
      'onTime' as const,
      'lateAfterDeadline' as const,
      'afterDetermination' as const,
    ),
    fc.integer({ min: 0, max: 2 }).map((n) => n === 0),
    fc.integer({ min: 0, max: 3 }).map((n) => n === 0),
  )
  .map(
    ([source, value, pubOffset, delayed, prov]) =>
      new PublishObservationCommand(source, value, pubOffset, delayed, prov),
  );
const availCmd = fc
  .nat(10)
  .map((idx) => new MakeObservationAvailableCommand(idx));
const revisionCmd = fc
  .tuple(
    fc.nat(10),
    fc.constantFrom('98', '100', '102'),
    fc.integer({ min: 0, max: 4 }).map((n) => n === 0),
  )
  .map(([idx, val, bad]) => new PublishRevisionCommand(idx, val, bad));
const dupCmd = fc
  .tuple(fc.nat(10), fc.boolean())
  .map(([idx, newId]) => new DuplicateObservationCommand(idx, newId));
const eventCmd = fc
  .tuple(
    fc.constantFrom(
      'sourceOutage' as const,
      'sourceReplacement' as const,
      'definitionDrift' as const,
      'corporateAction' as const,
    ),
    fc.constantFrom(
      'primary' as const,
      'secondary' as const,
      'backup' as const,
    ),
  )
  .map(([type, source]) => new SourceEventCommand(type, source));
const attemptCmd = fc
  .option(fc.integer({ min: 0, max: TIME_SLOTS.length - 1 }), {
    nil: undefined,
  })
  .map((hist) => new AttemptSettlementCommand(hist));

const lifecycleCommandArbs = [
  advanceCmd,
  advanceCmd,
  advanceCmd,
  advanceCmd,
  publishCmd,
  publishCmd,
  publishCmd,
  publishCmd,
  revisionCmd,
  revisionCmd,
  revisionCmd,
  availCmd,
  availCmd,
  dupCmd,
  dupCmd,
  attemptCmd,
  attemptCmd,
  eventCmd,
];

export interface StatefulRunOptions {
  runs?: number;
  seed?: number;
  path?: string;
  maxCommands?: number;
  onCheckpoint?: (cp: LifecycleCheckpointEmission) => void;
}

export interface StatefulCounterexample {
  seed: number;
  path: string;
  shrinks: number;
  error: string;
  commands: string[];
  profile: PolicyProfile;
  observations: EvidenceObservation[];
  events: WorldEvent[];
  asOf: string;
}

export interface StatefulSuiteReport {
  runsRequested: number;
  runsExecuted: number;
  seed: number;
  passed: boolean;
  durationMs: number;
  coverage: LifecycleCoverage;
  counterexample?: StatefulCounterexample;
}

export function runStatefulLifecycleSuite(
  options: StatefulRunOptions = {},
): StatefulSuiteReport {
  const runs = options.runs ?? DEFAULT_CI_LIFECYCLE_RUNS;
  const seed = options.seed ?? DEFAULT_STATEFUL_SEED;
  const maxCommands = options.maxCommands ?? MAX_COMMANDS_PER_LIFECYCLE;
  const start = Date.now();
  const aggregateCoverage = emptyCoverage();

  let failingSnapshot:
    | {
        error: string;
        commands: string[];
        profile: PolicyProfile;
        observations: EvidenceObservation[];
        events: WorldEvent[];
        asOf: string;
      }
    | undefined;

  const details = fc.check(
    fc.property(
      profileArb,
      fc.commands(lifecycleCommandArbs, { maxCommands }),
      (profile, cmds) => {
        const spec = makeLifecycleSpec(profile);
        const validation = validateClaim(spec);
        if (!validation.valid) {
          throw new Error(
            `Generated invalid lifecycle spec: ${JSON.stringify(validation.issues)}`,
          );
        }
        const model: LifecycleModelState = {
          spec,
          profile,
          slot: 0,
          nextId: 1,
          observations: [],
          events: [],
          pendingAvailability: [],
          recordedCommands: [],
          checkpoints: [],
          primaryDisrupted: false,
          primaryRevised: false,
          sawPending: false,
          malformedInjected: false,
          coverage: emptyCoverage(),
          ...(options.onCheckpoint !== undefined
            ? { onCheckpoint: options.onCheckpoint }
            : {}),
        };
        const system: LifecycleSystem = { spec };
        try {
          fc.modelRun(() => ({ model, real: system }), cmds);
          if (model.slot < 8) {
            model.slot = 8;
            model.recordedCommands.push(`advanceTime(${TIME_SLOTS[8]})`);
            verifyStepInvariants(
              model,
              system,
              { asOf: TIME_SLOTS[8] },
              8,
              false,
            );
          }
        } catch (error) {
          failingSnapshot = {
            error: error instanceof Error ? error.message : String(error),
            commands: [...model.recordedCommands],
            profile: structuredClone(model.profile),
            observations: structuredClone(model.observations),
            events: structuredClone(model.events),
            asOf: TIME_SLOTS[model.slot]!,
          };
          throw error;
        } finally {
          mergeCoverage(aggregateCoverage, model.coverage);
        }
      },
    ),
    {
      numRuns: runs,
      seed,
      ...(options.path !== undefined ? { path: options.path } : {}),
    },
  );

  const durationMs = Date.now() - start;
  if (details.failed) {
    const failurePath = details.counterexamplePath ?? '';
    const counterexample: StatefulCounterexample = {
      seed: details.seed,
      path: failurePath,
      shrinks: details.numShrinks,
      error:
        failingSnapshot?.error ??
        (details.errorInstance instanceof Error
          ? details.errorInstance.message
          : 'Stateful lifecycle invariant failed'),
      commands: failingSnapshot?.commands ?? [],
      profile: failingSnapshot?.profile ?? {
        corrections: 'freezeAtDetermination',
        sourceConflict: 'precedence',
        latePublication: 'reject',
        sourceReplacement: 'fallback',
        provisional: 'finalOnly',
        missingData: 'review',
      },
      observations: failingSnapshot?.observations ?? [],
      events: failingSnapshot?.events ?? [],
      asOf: failingSnapshot?.asOf ?? TIME_SLOTS[0],
    };
    return {
      runsRequested: runs,
      runsExecuted: details.numRuns,
      seed: details.seed,
      passed: false,
      durationMs,
      coverage: aggregateCoverage,
      counterexample,
    };
  }

  return {
    runsRequested: runs,
    runsExecuted: details.numRuns,
    seed: details.seed,
    passed: true,
    durationMs,
    coverage: aggregateCoverage,
  };
}

/** Deterministic CLI entrypoint for `pnpm run test:stateful` */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const deep = args.includes('--deep') || process.env.CLAIMLINT_DEEP === '1';
  const json = args.includes('--json');
  const runsArg = args.find((a) => a.startsWith('--runs='));
  const seedArg = args.find((a) => a.startsWith('--seed='));
  const runs = runsArg
    ? Number(runsArg.slice('--runs='.length))
    : deep
      ? DEFAULT_DEEP_LIFECYCLE_RUNS
      : DEFAULT_CI_LIFECYCLE_RUNS;
  const seed = seedArg
    ? Number(seedArg.slice('--seed='.length))
    : DEFAULT_STATEFUL_SEED;

  const report = runStatefulLifecycleSuite({ runs, seed });
  if (json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    const covered = Object.entries(report.coverage)
      .filter(([, hit]) => hit)
      .map(([name]) => name)
      .sort(lexical);
    const uncovered = Object.entries(report.coverage)
      .filter(([, hit]) => !hit)
      .map(([name]) => name)
      .sort(lexical);
    process.stdout.write(
      [
        `ClaimLint stateful lifecycle fuzzing (${report.runsExecuted} runs, seed ${report.seed}, ${report.durationMs}ms)`,
        `Status: ${report.passed ? 'PASS' : 'FAIL'}`,
        `Covered categories (${covered.length}/${covered.length + uncovered.length}): ${covered.join(', ')}`,
        ...(uncovered.length ? [`Uncovered: ${uncovered.join(', ')}`] : []),
        ...(report.counterexample
          ? [
              `Error: ${report.counterexample.error}`,
              `Replay: --seed ${report.counterexample.seed} --path ${report.counterexample.path}`,
              `Commands:\n${report.counterexample.commands.map((c, i) => `  ${i + 1}. ${c}`).join('\n')}`,
            ]
          : []),
      ].join('\n') + '\n',
    );
  }
  if (!report.passed) process.exitCode = 1;
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase()
) {
  await main();
}

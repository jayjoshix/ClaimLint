# ClaimLint Impact: Adversarial Semantic Change Analysis

ClaimLint Impact compares two validated `ClaimSpecV1` specifications (`OLD` and `NEW`) against shared evidence and evaluation histories (`H = { evidence, context }`) to search for distinguishing witnesses under ClaimLint's configured shrink operators where normative settlement behavior diverges.

> **Scope boundary:** `NO_DIFFERENCE_FOUND_IN_SEARCH` reflects only the executed bounded search profile, seed, and run count. It is **not** a formal proof of semantic equivalence or a guarantee of a safe upgrade. Even `NO_SEMANTIC_SPEC_CHANGE` means only that the two specs share the identical resolver-relevant ClaimSpec V1 projection; legal text or external ingestion assumptions remain outside V1. ClaimLint Impact introduces zero changes to frozen ClaimSpec V1 settlement semantics, `schemas/v1/`, or `conformance/v1/`.

---

## Core Definitions

- **Structural semantic delta (`structuralDelta`):** Deterministic classification of fields read by `resolve()` (`schemaVersion`, `reference.{entityId, metricId, definitionId, unit, reportingPeriod}` including `reportingPeriod.calendar`, `condition`, canonically compared `sources` indexed by `sourceId`, `timing`, `policies.*`, `policies.dispute.processId`, and `payout`), reported using RFC 6901 JSON Pointers (`oldPath`, `newPath`) plus `sourceId` when referencing array entries. Source array reordering without semantic property changes produces zero structural deltas. Non-behavioral prose labels (`id`, `title`, `description`, `provenance`, `entityName`, `metricName`, `metricDefinition`, `source.name`, `source.reference`, `dispute.description`, `dispute.reference`) are tracked separately under `cosmeticChanges`.
- **Semantic-empty short-circuit (`NO_SEMANTIC_SPEC_CHANGE`):** When canonical semantic projections match (`identicalSemanticProjection: true`, equivalent to `structuralDelta.length === 0`), Impact returns immediately without fuzzing and reports provenance changes separately if manifests were supplied.
- **Distinguishing shared history (`H`):** One byte-identical serialized `(EvidenceSet, EvaluationContext)` pair supplied unmodified to both `OLD` and `NEW` (guarded inside `evaluateBoth`). Neither specification receives customized evidence.
- **Source membership & version-relative integrity:** Sources present in only `OLD` or only `NEW` remain in the shared `ComparisonUniverse`. Differences arising because one version admits a source or cross-unit revision that the other ignores or rejects (including version-relative `EVIDENCE_INTEGRITY`, e.g., `policies.units: "exact"` vs `"convertUSD"`) are preserved as valid semantic impacts.
- **Generator artifact policy:** A history has a generic generator/shrinker integrity defect iff it fails `EvidenceSet`/`EvaluationContext` schemas, violates `settlementAttemptAt <= asOf` or `availableAt >= publishedAt`/`occurredAt`, contains conflicting payloads under the same `id`, or contains a dangling, cyclic, cross-source, or backward-timestamp `revises` edge. Unless the starting witness already contained a generic integrity defect, shrinking rejects candidates introducing one—while preserving legitimate version-relative `EVIDENCE_INTEGRITY` distinctions.
- **1-minimal shrunk witness under configured shrink operators:** No single configured local shrink pass (`commands` element removal, `settlementAttemptAt` removal, event removal, observation removal, `revises` link detachment, or `availableAt` collapse to `publishedAt`) yields a strictly smaller valid history preserving OLD/NEW divergence without introducing a generic integrity defect. This is a local fixed point, not a claim of global mathematical minimality.
- **Delta relevance reduction:** Greedy valid-hybrid ablation relative to the current witness classifies changed groups into:
  - `relevantForThisWitness`: validated hybrid without the change diverges from `NEW` on this witness;
  - `irrelevantForThisWitness`: validated hybrid without the change still reproduces `NEW` on this witness (it may still diverge under other histories);
  - `undetermined`: isolated removal produced an invalid `ClaimSpecV1` hybrid due to coupled static constraints (never silently treated as proved root cause or proved irrelevant).
- **Provenance attribution (`associatedSourceBindings`):** Links witness-relevant ClaimSpec paths to validated `ProvenanceManifestV1` citations including resolved document `id`, `title`, `version`, `localPath`/`sourceUri`, `contentDigest`, derivation, and locator. Associations do not prove legal causation.
- **Reference-confirmed witness:** Verified offline in repository CI/testing (`adversarial/impact-reference.ts`) via `TS(OLD, H) == Python(OLD, H)`, `TS(NEW, H) == Python(NEW, H)`, and `Python(OLD, H) != Python(NEW, H)`. Any disagreement or failure yields `verified = false`. Public npm execution always stamps `referenceVerification: { verified: false, mode: "typescript-only" }`.

---

## Normative Semantic Comparison Surface

Divergence comparison reuses `canonicalResolutionResult` (`src/identity.ts`) over:

- `status`
- `terminal`
- `payout`
- `reviewProcessId`
- `reasonCodes`
- `evidenceUsed` (deduplicated and sorted canonically)

`engineVersion`, diagnostic `trace`, and timings are excluded.

---

## Impact Taxonomy & Deterministic Precedence

All applicable dimensions are preserved in `impactClasses[]` ordered by descending precedence (`primaryImpact = impactClasses[0]`):

| Priority | Impact Class                | Meaning                                                                                                                                       |
| -------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 1        | `OUTCOME_FLIP`              | Both decisions are terminal settlements with opposite binary outcomes (`YES <-> NO`). Non-terminal `REVIEW_REQUIRED` is never `OUTCOME_FLIP`. |
| 2        | `TERMINALITY_CHANGE`        | One version reaches terminal `YES`/`NO` while the other is non-terminal (`PENDING`, `REVIEW_REQUIRED`, `UNDEFINED`).                          |
| 3        | `PAYOUT_CHANGE`             | Monetary `payout` currency, presence, or amount differs.                                                                                      |
| 4        | `STATUS_CHANGE`             | Normative `status` values differ.                                                                                                             |
| 5        | `REVIEW_ROUTING_CHANGE`     | `reviewProcessId` differs or either outcome is `REVIEW_REQUIRED` with differing status/reasons.                                               |
| 6        | `FINALITY_CHANGE`           | Divergence involves timing/finality cutoffs, late/post-determination evidence, `latePublication`, `corrections`, or `settlementAttemptAt`.    |
| 7        | `AUTHORITY_CHANGE`          | Selected `evidenceUsed` observations originate from differing `sourceId` sets or source-replacement/priority routes.                          |
| 8        | `EVIDENCE_SELECTION_CHANGE` | `evidenceUsed` observation IDs differ within or across sources.                                                                               |
| 9        | `POLICY_STATE_CHANGE`       | Non-terminal policy state changes (`*_POLICY_MISSING`, `REVIEW_REQUIRED`, `PENDING`).                                                         |
| 10       | `REASON_CHANGE`             | Normative `reasonCodes` differ.                                                                                                               |

---

## Search Profiles, Limits & CLI

| Profile      | Snapshot Probes + Random Runs | Stateful Runs (Max Command Steps)      |
| ------------ | ----------------------------- | -------------------------------------- |
| `default`    | Directed probes + `400` runs  | Directed lifecycle + `80` runs (`6`)   |
| `--stateful` | Directed probes + `400` runs  | Stateful-first + `240` runs (`10`)     |
| `--deep`     | Directed probes + `2500` runs | Extended lifecycle + `400` runs (`10`) |

Note: `default` includes bounded lifecycle exploration (`80` runs plus directed `publish -> determine -> revise -> settle` sequences), so lifecycle-sensitive rule changes such as `corrections` or `latePublication` are detected without requiring `--stateful`. Input `--runs` is bounded to `[1, 50000]`, `statefulRuns` to `[0, 10000]`, `--seed` to signed 32-bit integers, and files to 8 MiB each.

```sh
claimlint impact <old-claim> <new-claim> [--runs <n>] [--seed <n>] [--stateful] [--deep] [--old-provenance <file> --new-provenance <file>] [--witness-out <file>] [--root <dir>] [--format text|json]
claimlint impact replay <witness-file> <old-claim> <new-claim> [--format text|json]
```

- **Exit `0`**: `NO_SEMANTIC_SPEC_CHANGE`, `NO_DIFFERENCE_FOUND_IN_SEARCH` (not an equivalence proof), or `REPLAY_CONFIRMED`.
- **Exit `1`**: `DIFFERENCE_FOUND` (semantic behavioral difference discovered and verified—not a process crash) or `REPLAY_MISMATCH`.
- **Exit `2`**: `INVALID_COMPARISON`, `UNSUPPORTED_COMPARISON`, `INVALID_WITNESS`, `INVALID_SPEC`, or malformed CLI inputs.

---

## Interoperability & Case Studies

- **Synthetic amendment demonstration:** [`examples/impact/`](../examples/impact/claim-v1.json) pairs a baseline and amended synthetic freight rulebook (`latestUntilSettlement` + `halfUp` vs `freezeAtDetermination` + `halfEven`) with strict content-verified provenance manifests.
- **MarketSpec complementarity:** [`interop/marketspec/impact-demo.ts`](../interop/marketspec/impact-demo.ts) translates constructed MarketSpec v0.1 amendment pairs through the frozen MarketSpec adapter (`tie_behavior` and `revision_policy`) and analyzes their ClaimSpec impact with source-contract provenance. These constructed examples demonstrate adapter + Impact composition rather than claims about upstream MarketSpec bugs. No checked-in real external contract passes the V1 support gate today.

# ClaimLint V1 Reference Disagreements & Specification Clarifications

This document records every specification ambiguity, documentation gap, canonical identity check, and differential discrepancy identified during **Milestone 3** and the **Milestone 3 Closure Pass** while building and verifying the independent Python V1 reference settlement resolver (`reference/python/`) against the frozen TypeScript production engine (`0.1.1`).

Per ClaimLint V1 compatibility rules, **no existing TypeScript production settlement behavior, `schemas/v1/`, or `conformance/v1/` expectation was altered**.

---

## Classification Taxonomy

| Classification   | Meaning                                                                                                                                                     |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SPEC_AMBIGUITY` | Published documentation originally left behavior underspecified; multiple reasonable interpretations existed.                                               |
| `DOC_GAP`        | Production TypeScript behavior is deterministic and stable, but public documentation omitted or blurred the rule.                                           |
| `DOCUMENTED`     | Ambiguity or documentation gap has been promoted cleanly into the normative V1 docs (`schema.md`, `compatibility.md`, `conformance.md`, `architecture.md`). |
| `IDENTITY_GAP`   | Difference or edge case in canonical JSON serialization or SHA-256 semantic digest rules.                                                                   |
| `TS_BUG`         | Verified defect in the TypeScript production engine (`0` found requiring V1 semantic changes).                                                              |
| `PYTHON_BUG`     | Initial defect or divergence in the independent Python reference resolved during differential calibration.                                                  |
| `NO_ISSUE`       | Verified identical across TypeScript and Python with no spec gap found.                                                                                     |

---

## Summary Counts (Milestone 3 Closure Pass, Seed `20261128`)

- **Canonical identity cross-language corpus (`canonical/v1/vectors.json` + edge parity suites):** `6 / 6` vector groups passing plus cross-language edge tests ([`test/canonical-edges.test.ts`](../test/canonical-edges.test.ts), [`reference/python/tests/test_canonical.py`](../reference/python/tests/test_canonical.py)) covering empty keys/strings, mixed BMP & surrogate-pair UTF-16 key sorting, nested object ordering, explicit `null` vs omitted fields, duplicate vs same-ID conflicts, offsets, and `> 2^53` decimals (`NO_ISSUE`).
- **Normative V1 conformance (`conformance/v1/`):** `29 / 29` vectors passing in both TypeScript and Python with identical semantic digests.
- **CI differential mode:** `2,000` un-prefiltered generated snapshots + `150` stateful lifecycles (`396` unique checkpoints) — **`0` mismatches**.
- **Deep differential mode (`--deep`):** `25,000` un-prefiltered generated snapshots + `800` stateful lifecycles (`1,855` unique checkpoints across all `10` checkpoint tags) — **`0` mismatches**.
- **Differential semantic mutation audit (`mutation/v1/manifest.json`):** **`35 / 35`** TypeScript mutants killed overall (`35 / 35` by generated `snapshots+stateful` alone; `35 / 35` by the `34`-case non-conformance targeted corpus in [`adversarial/differential-targets.ts`](../adversarial/differential-targets.ts); `11 / 11` Milestone-2 regression-only mutants caught; `0` survived; `0` errored; `0` baseline disagreements); see [`reference-implementation.md`](reference-implementation.md).

---

## Recorded Specification Ambiguities, Documentation Gaps & Resolutions

### 1. Premature Publication Boundary and Revision Anchoring (`SPEC_AMBIGUITY`, `DOC_GAP` -> `DOCUMENTED`)

- **Observed behavior (`snap-20261128-985`):**
  1. Standalone observation admissibility rejects `publishedAt < timing.observationEnd` with trace code `PREMATURE_PUBLICATION_REJECTED` (NOT `publishedAt < timing.observationStart`). Note that [`src/codes.ts`](../src/codes.ts) describes `PREMATURE_PUBLICATION_REJECTED` accurately (`published before timing.observationEnd`), while [`test/resolver.test.ts`](../test/resolver.test.ts) earlier referred informally to `"pre-period publication"` using a timestamp prior to `observationStart`.
  2. When a prematurely published observation (`obs-0`, matching entity, metric, reporting period, unit compatibility, and outage retention) is revised by a valid in-window observation (`obs-rev-1`, `publishedAt >= timing.observationEnd`, `publishedAt >= obs-0.publishedAt`, `availableAt >= obs-0.availableAt`), TypeScript validates the revision chain (`REVISION_CHAIN_VALIDATED`) and settles cleanly (`CONDITION_EVALUATED`, `evidenceUsed: ["obs-0", "obs-rev-1"]`).
  3. By contrast, an observation rejected for `LATE_PUBLICATION_REJECTED`, `UNIT_REJECTED`, or `PERIOD_REJECTED` is **not** retained as a valid revision anchor; any observation pointing `revises` to it fails with `EVIDENCE_INTEGRITY`.
- **Minimal reproduction:**

```json
{
  "timing": {
    "observationStart": "2027-01-01T00:00:00Z",
    "observationEnd": "2027-04-01T00:00:00Z",
    "publicationDeadline": "2027-05-01T00:00:00Z",
    "determinationAt": "2027-05-10T00:00:00Z",
    "settlementAt": "2027-05-15T00:00:00Z"
  },
  "observations": [
    {
      "id": "obs-0",
      "publishedAt": "2027-01-01T00:00:00Z",
      "availableAt": "2027-05-15T00:00:00Z",
      "value": "-0.01"
    },
    {
      "id": "obs-rev-1",
      "revises": "obs-0",
      "publishedAt": "2027-05-01T00:00:00Z",
      "availableAt": "2027-05-15T00:00:00Z",
      "value": "9007199254740992"
    }
  ]
}
```

- **Status & Normative Targets:** **`DOCUMENTED`** in [`schema.md`](schema.md) (`Premature Publication, Conflict Attribution, and Contingency Precedence`) and [`architecture.md`](architecture.md) (`Resolver evaluation order`), regressed in both [`test/resolver.test.ts`](../test/resolver.test.ts) and [`reference/python/tests/test_resolver.py`](../reference/python/tests/test_resolver.py).
- **Compatibility Impact:** Backward-compatible documentation clarification; frozen V1 TypeScript settlement behavior and canonical digests unchanged.

---

### 2. `SAME_SOURCE_CONFLICT` vs `SOURCE_CONFLICT_*` Attribution (`SPEC_AMBIGUITY`, `DOC_GAP` -> `DOCUMENTED`)

- **Observed behavior (`snap-20261128-957`, `snap-20261128-38`):**
  When multiple surviving head observations disagree in normalized rounded value:
  - Under `policies.sourceConflict == "precedence"` (single winning source): emits `UNDEFINED / SAME_SOURCE_CONFLICT`.
  - Under `policies.sourceConflict == "review"`: emits `REVIEW_REQUIRED / SOURCE_CONFLICT_REVIEW` **even when all conflicting heads originate from the same `sourceId`**.
  - Under omitted `policies.sourceConflict`: emits `UNDEFINED / SOURCE_CONFLICT_POLICY_MISSING` **even when all conflicting heads originate from a single `sourceId`**.
- **Minimal reproduction:** Two surviving heads `a` (`value: "30"`) and `b` (`value: "32"`) both with `sourceId: "issuer"` under `policies.sourceConflict = "review"` (`SOURCE_CONFLICT_REVIEW`) vs omitted `policies.sourceConflict` (`SOURCE_CONFLICT_POLICY_MISSING`) vs `"precedence"` (`SAME_SOURCE_CONFLICT`).
- **Status & Normative Targets:** **`DOCUMENTED`** in [`schema.md`](schema.md) (`sourceConflict attribution`) and [`architecture.md`](architecture.md) (Stage 11), regressed in both TypeScript and Python suites.
- **Compatibility Impact:** Backward-compatible documentation clarification; V1 behavior and canonical digests unchanged.

---

### 3. Global Filter Pass Ordering, Policy-vs-Integrity Ordering, `evidenceUsed` Rules & Conflict Priority (`SPEC_AMBIGUITY`, `DOC_GAP` -> `DOCUMENTED`)

- **Observed behavior (`snap-1125`, `1194`, `1205`, `1416`, `1750`, `14898`, `snap-596`, `stateful-cp-53`, `64`, `1514`):**
  1. **Ordered global pipeline & `definitionDrift` placement:** Checks execute across the normative 11-stage precedence summarized in [`architecture.md`](architecture.md) (`Resolver evaluation order`). Inside contingency evaluation, unhandled replacement events precede structural metric events (sorted by UTF-16 `id`), which precede `definitionId`-mismatched observations (`definitionDrift`, sorted by UTF-16 `id`), even across multiple active sources (`snap-20261128-596`).
  2. **`CORRECTIONS_POLICY_MISSING` vs `EVIDENCE_INTEGRITY` vs `CORRECTION_REVIEW`:** Omitted `policies.corrections` short-circuits prior to walking `revises` links (`snap-1194`), whereas `policies.corrections == "review"` validates all candidate chains (`EVIDENCE_INTEGRITY`) before returning `CORRECTION_REVIEW` (`stateful-cp-64`).
  3. **`CONTINGENCY_POLICY_CONFLICT` precedes `CONTINGENCY_REVIEW` (`snap-14898`):** Mixed `yes`/`no` alongside `review` returns `UNDEFINED / CONTINGENCY_POLICY_CONFLICT` rather than `REVIEW_REQUIRED`.
  4. **Exact `evidenceUsed` scope:** Contingent exits retain all evaluated contingency evidence IDs plus active outage context; post-revision exits (`EVIDENCE_INTEGRITY`, `CORRECTION_REVIEW`, `PROVISIONAL_*`, `UNIT_POLICY_MISSING`, conflicts, `CONDITION_EVALUATED`) retain all previously validated revision ancestor IDs on the winning scope.
  5. **`definitionId` mismatch under `precedence` (`snap-1416`):** Ignored when a higher-priority source holds viable evidence or structural events.
- **Status & Normative Targets:** **`DOCUMENTED`** in [`architecture.md`](architecture.md) (`Resolver evaluation order`) and [`schema.md`](schema.md) (`Normative evidenceUsed Semantics`), regressed in both TypeScript and Python suites.
- **Compatibility Impact:** Backward-compatible documentation clarification; frozen V1 behavior and digests unchanged.

---

### 4. Outage Context, Cached Evidence, `definitionId` Requirement & Independent Source Availability (`SPEC_AMBIGUITY`, `DOC_GAP` -> `DOCUMENTED`)

- **Observed behavior (`snap-368`, `516`, `2773`, `3398`, `9438`, `15270`, `24082`):**
  1. When a source experiences `sourceOutage` or `sourceReplacement`, any independent non-replacement source retaining viable observations **with matching `definitionId === reference.definitionId`** (`INDEPENDENT_SOURCE_REMAINS_AVAILABLE`) prevents `SOURCE_REPLACEMENT_POLICY_MISSING` / contingency failure (`snap-20261128-2773` confirmed that wrong-`definitionId` observations on an independent source do **not** suppress replacement failure, though they still count toward `precedence` selection).
  2. Likewise, cached retention immunity (`availableAt <= occurredAt`) requires `definitionId === reference.definitionId`.
  3. Under `sourceConflict == "precedence"`, outage IDs from strictly higher-priority down sources enter `evidenceUsed`, while strictly lower-priority outages are omitted; under non-`precedence` modes, active pool outage context propagates.
  4. Unactivated backup sources have their own events ignored; under `sourceReplacement == "fallback"`, predecessor outage/replacement activates declared backups even when cached evidence keeps the predecessor viable (`sourceConflict` arbitrates).
- **Status & Normative Targets:** **`DOCUMENTED`** in [`architecture.md`](architecture.md) (`Authority and normalization`), regressed in both TypeScript and Python suites (`snap-20261128-2773`).
- **Compatibility Impact:** Backward-compatible documentation clarification; frozen V1 behavior and digests unchanged.

---

### 5. Reason-Code Ordering Decision (`SPEC_AMBIGUITY` -> `DOCUMENTED`)

- **Clarified rule:** V1 emits a single primary reason code (`reasonCodes.length === 1`), selected deterministically by the normative V1 evaluation precedence. Both [`compatibility.md`](compatibility.md) and [`conformance.md`](conformance.md) document that canonical serialization preserves `reasonCodes` array order rather than re-sorting (unlike `evidenceUsed`), freezing this representation for V1; any future multi-code `reasonCodes` design would require an explicit major version decision.
- **Status & Normative Targets:** **`DOCUMENTED`** in [`compatibility.md`](compatibility.md) (`Reason-Code Ordering and Primary Code Selection`) and [`conformance.md`](conformance.md) (`Stable vs implementation-specific behavior`).
- **Compatibility Impact:** Frozen V1 canonical hash contract; zero compatibility breakage.

---

### 6. Cross-Language Canonical Serialization & Numeric/Temporal Edges (`IDENTITY_GAP` -> `NO_ISSUE`)

- Verified via [`canonical/v1/vectors.json`](../canonical/v1/vectors.json) plus Closure Pass edge suites ([`test/canonical-edges.test.ts`](../test/canonical-edges.test.ts), [`reference/python/tests/test_canonical.py`](../reference/python/tests/test_canonical.py), [`reference/python/tests/test_time.py`](../reference/python/tests/test_time.py)):
  - **Object key sorting & raw helpers:** Empty strings/keys (`""`), UTF-16BE (`utf-16-be`) ordering across BMP and supplementary surrogate pairs (`\U0001f600` before `\ue000`), deep nesting, preserved array ordering, and omitted vs explicit `null` distinction (`NO_ISSUE`).
  - **Evidence & decimal identity:** Offset-normalized duplicate coalescing, distinct preservation of conflicting same-ID payloads, and exact `> 2^53` decimals (`NO_ISSUE`).
  - **Temporal bounds & calendar rules:** Exact `-271821-04-20T00:00:00Z` .. `+275760-09-13T00:00:00Z` bounds and `±1ns` rejection, proleptic & century leap-year rules (`1900`, `2100`, `2000`, `2400`, `0000`, `-000004`, `-000001`), extreme offsets crossing UTC date/year boundaries, 1..9 vs 10 fractional digits, non-UTC `TZ` invariance, and `:60` leap-second rejection (`NO_ISSUE`).
  - **Fail-closed schema validator subset:** [`reference/python/claimlint_ref/validation.py`](../reference/python/claimlint_ref/validation.py) enforces `SUPPORTED_SCHEMA_KEYWORDS` (exact 21 keywords used by `schemas/v1/`) and `SUPPORTED_SCHEMA_TYPES`, raising `UnsupportedSchemaKeywordError` on unsupported keywords/types (`DOCUMENTED` in [`conformance.md`](conformance.md) and [`reference-implementation.md`](reference-implementation.md)).

---

## Python Reference Differential Calibration Summary (`PYTHON_BUG` Resolved)

During iterative differential calibration (`r1`–`r7`, CI, `--deep`, and Closure Pass hardening), every divergence exposed in the Python reference implementation was traced and resolved:

- Empty backup fallback under `sourceReplacement == "fallback"` previously errored instead of falling through to `missingData`.
- Per-source validation loop replaced by the global pass pipeline.
- Added exact `SOURCE_CONFLICT_*` vs `SAME_SOURCE_CONFLICT` mode sensitivity, `CONTINGENCY_POLICY_CONFLICT` precedence over `CONTINGENCY_REVIEW`, premature parent revision anchoring (`snap-985`), `validated_parent_ids` propagation onto post-revision `PROVISIONAL_*` / `UNIT_POLICY_MISSING` / conflict exits, and fallback activation rules for cached parents.
- Fixed cross-source multi-contingency route priority order (`snap-20261128-596`: replacement events -> structural events -> `definitionId` mismatches in UTF-16 `id` order).
- Fixed wrong-`definitionId` observations on independent/cached sources (`snap-20261128-2773`: `has_indep_viable_obs` and cached outage immunity require `definitionId === reference.definitionId`).
- **No `TS_BUG` requiring frozen V1 semantic changes was discovered.**

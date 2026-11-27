# Adversarial testing (V2)

ClaimLint verifies V1 settlement semantics across five complementary testing
layers rather than relying on one test style:

| Layer                                                      | Input / subject                                           | What it proves (and does not prove)                                                              |
| ---------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| **Conformance** (`conformance/v1/`)                        | Curated vectors -> expected normalized semantic digests   | Agreement with 29 fixed V1 semantic vectors; not exhaustive over combinations.                   |
| **Named regressions** (`test/*.test.ts`)                   | Hand-written edge cases and historical defects            | Preserves known boundary, lifecycle, arithmetic, and CLI invariants.                             |
| **Generated properties** (`src/check.ts`)                  | Generated individual worlds -> 12 property invariants     | Exercises policy completeness and single-state algebraic laws.                                   |
| **Independent arithmetic oracle** (`src/reference.ts`)     | Rational & digit-string models vs `decimal.ts`            | Cross-checks exact base-10 comparison, scale shift, and tie-breaking.                            |
| **Stateful lifecycle fuzzing** (`adversarial/stateful.ts`) | Generated sequences of events -> 11 lifecycle invariants  | Exercises transitions across time, publication, availability, outage, replacement, and finality. |
| **Semantic mutation testing** (`adversarial/mutation.ts`)  | 35 intentionally buggy V1 source mutants -> 5 test layers | Verifies that the test layers actually fail on realistic settlement bugs.                        |

Passing all layers is **not** a formal proof of correctness, legal
enforceability, or completeness for unrepresented real-world contract clauses.

## Running locally vs CI

```sh
# Standard deterministic CI runs (400 stateful sequences; 35 isolated mutants)
pnpm run test:stateful
pnpm run test:mutations
pnpm run test:adversarial

# Single mutant or JSON output
pnpm run test:mutations -- --mutation AUTH001
pnpm run test:mutations -- --json

# Deeper local runs (5,000 stateful sequences; doubled probe multipliers)
pnpm run test:stateful -- --deep
pnpm run test:mutations -- --deep
```

## Stateful lifecycle fuzzing

[`adversarial/stateful.ts`](../adversarial/stateful.ts) models an append-only
contract lifecycle using `fast-check`'s model-based command runner (`fc.commands`
and `fc.modelRun`). It does **not** reimplement `resolve()` inside the model;
instead, it records checkpoints, policy scopes, and lifecycle actions to assert
high-level transition invariants.

### Bounded generation model

- **Time grid:** 10 ordered instants (`observationStart` through `farFuture`),
  including `+1s` boundary offsets past `publicationDeadline`,
  `determinationAt`, and `settlementAt`.
- **Command limits:** at most 12 commands per sequence, 3 sources (`primary`,
  `secondary`, `backup` replacing `primary`), 20 observations, and 8 world
  events.
- **Commands:** `AdvanceTimeCommand`, `PublishObservationCommand` (on-time,
  late, delayed availability, provisional/final), `MakeObservationAvailableCommand`,
  `PublishRevisionCommand` (coherent and bounded malformed chains),
  `DuplicateObservationCommand` (exact and distinct-ID alias),
  `SourceEventCommand` (`sourceOutage`, `sourceReplacement`, `definitionDrift`,
  `corporateAction`), and `AttemptSettlementCommand` (current and historical
  `settlementAttemptAt`).
- **Shrinking and replay:** failing sequences shrink via `fast-check` and emit
  `seed`, `path`, minimal command history, profile, and evidence snapshot. Replay
  any counterexample with `--seed=<seed> --path=<path>`.

### Lifecycle invariant catalogue

| ID      | Name                                  | Scope                                                           | Preconditions                                                                                                               | Assertion                                                                                                                                                                | Exclusions                                                                        |
| ------- | ------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| `LC-01` | `LIFECYCLE_DETERMINISM`               | All valid specs                                                 | Any state and context                                                                                                       | Cloned re-execution yields identical canonical JSON and semantic digest.                                                                                                 | None.                                                                             |
| `LC-02` | `TERMINAL_FINALITY`                   | `freezeAtDetermination`, `latestUntilSettlement`                | Previously terminal (`YES`/`NO`) at `decisionSlot >= max(cutoffSlot, 7)` and logical clock strictly past `cutoffSlot`       | Post-cutoff arrivals and advancing `asOf` preserve terminal semantic digest.                                                                                             | Unset `corrections`, `corrections = review`, or arrivals at `slot <= cutoffSlot`. |
| `LC-03` | `AUTHORITY_STABILITY`                 | `sourceConflict = precedence`                                   | Single clean on-time final `primary` observation with no primary outage/revision/structural disruption                      | Lower-priority observations or irrelevant secondary/backup events preserve solo primary status, payout, and `evidenceUsed`.                                              | Primary disruptions/revisions or `sourceConflict = review`.                       |
| `LC-04` | `LATE_EVIDENCE_NON_RETROACTIVITY`     | All valid specs                                                 | Prior checkpoint `(E1, C1)` followed only by evidence with `availableAt > cutoff(C1)` (plus `acceptUntilDetermination` cap) | Re-evaluating `C1` preserves its semantic digest; publications after `determinationAt` are excluded under `acceptUntilDetermination`.                                    | Unfrozen arrivals at `availableAt <= decisionAt(C1)`.                             |
| `LC-05` | `PUBLICATION_AVAILABILITY_SEPARATION` | All valid specs                                                 | Buffered observation published by deadline with `availableAt > cutoff`                                                      | Resolving with the unretrieved observation matches resolving without it.                                                                                                 | Observations with `availableAt <= cutoff`.                                        |
| `LC-06` | `REVISION_SUPERSESSION`               | `freezeAtDetermination`, `latestUntilSettlement`                | Coherent pre-cutoff single-head revision chain without malformed chains or source disruption                                | Must not yield `SAME_SOURCE_CONFLICT`, and appending a distinct-ID alias of the parent preserves semantic digest.                                                        | Multi-head same-source conflicts, `corrections = review`, or malformed chains.    |
| `LC-07` | `DUPLICATE_IDEMPOTENCE`               | All valid specs                                                 | Non-empty `observations` or `events`                                                                                        | Appending an exact deep clone preserves full canonical `ResolutionResult`.                                                                                               | None.                                                                             |
| `LC-08` | `ORDER_INVARIANCE`                    | All valid specs                                                 | Multiple observations or events                                                                                             | Reversing observation and event arrays preserves full canonical `ResolutionResult`.                                                                                      | Command execution order across time.                                              |
| `LC-09` | `VALID_REPLACEMENT_ONLY`              | Specs with `backup` replacing `primary`                         | `backup` observation present without cutoff-visible primary outage/replacement or without `sourceReplacement = fallback`    | `backup` ID never appears in `evidenceUsed`.                                                                                                                             | Active primary outage/replacement under `fallback`.                               |
| `LC-10` | `PENDING_PROGRESS`                    | All valid specs                                                 | Time transitions across `settlementAt`                                                                                      | Strictly before `settlementAt`, status is `PENDING`; at/after `settlementAt`, status is never `PENDING`, and `PENDING -> terminal` requires evidence or terminal policy. | None.                                                                             |
| `LC-11` | `REVIEW_NON_AUTOMATION`               | `freezeAtDetermination`, `latestUntilSettlement` with `dispute` | Previously `REVIEW_REQUIRED` past cutoff                                                                                    | Post-cutoff arrivals never automatically convert `REVIEW_REQUIRED` into `YES` or `NO`.                                                                                   | Pre-cutoff arrivals or unfrozen policies.                                         |

## Semantic mutation testing

The V1 mutation catalogue in [`mutation/v1/manifest.json`](../mutation/v1/manifest.json)
contains 35 domain-semantic mutations across comparators (`CMP001`–`CMP006`),
temporal admission (`TIME001`–`TIME006`), source authority (`AUTH001`–`AUTH005`),
revision integrity (`REV001`–`REV005`), finality/corrections (`FIN001`–`FIN004`),
rounding/decimal arithmetic (`ROUND001`–`ROUND002`, `DEC001`), unit scaling
(`UNIT001`–`UNIT002`), and validation/policy routes (`VAL001`–`VAL004`).

### Isolation and outcome definitions

- **Zero production contamination:** production `src/` contains no mutation
  flags or hooks. Each mutant executes inside an isolated temporary directory
  copying `src/` and `adversarial/`.
- **`ERROR` (not counted as a kill):** TypeScript syntax/semantic compilation
  diagnostics (checked incrementally via `ts.createLanguageService`) or harness
  failures are reported as `ERROR`, never inflated into semantic kills.
- **`KILLED`:** compiles cleanly and at least one of the five independent test
  layers detects the behavioral change.
- **`SURVIVED`:** compiles cleanly and passes every test layer without error.

### Interpreting mutation score

A 100% score against the 35-mutant V1 catalogue proves only that the test
suite catches those 35 modeled defects; it does **not** prove the absence of
unmodeled bugs, equivalent mutants outside the catalogue, or legal soundness.
Single-layer kills are explicitly surfaced alongside multi-layer kills so weak
or brittle coverage regions remain visible for future hardening.

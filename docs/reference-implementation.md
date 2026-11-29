# Independent Python Reference Resolver & Differential Verification

Milestone 3 provides an independent Python reference implementation of ClaimLint V1 semantics and a deterministic cross-language differential verification harness against the frozen TypeScript engine.

## Objectives and Implementation Independence

The Python reference engine (`reference/python/claimlint_ref/`) tests the ClaimLint V1 semantic contract across independent language runtimes (built from the public V1 contract and calibrated differentially against TypeScript):

- Primary V1 semantic sources used for the Python implementation: [`schemas/v1/`](../schemas/v1), [`conformance/v1/`](../conformance/v1), [`canonical/v1/`](../canonical/v1), [`docs/schema.md`](schema.md), [`docs/conformance.md`](conformance.md), [`docs/compatibility.md`](compatibility.md), [`docs/architecture.md`](architecture.md), and public error/reason codes.
- Production resolver/validation/evidence/decimal TypeScript sources (`src/resolver.ts`, `src/validation.ts`, `src/evidence.ts`, `src/decimal.ts`) were **not** mechanically translated as a port.
- Ambiguities discovered during independent implementation and differential calibration against TypeScript are documented transparently in [`docs/reference-disagreements.md`](reference-disagreements.md) and promoted into the normative V1 docs.

## Package Layout (`reference/python/`)

- Zero third-party dependencies (Python 3.12+ standard library only).
- `engineVersion`: `"0.1.1-pyref"` (excluded from semantic digests via `canonical_resolution_result`).

| Module                               | Responsibility                                                                                                                                                                                                               |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `claimlint_ref/decimal_semantics.py` | Isolated `Context(prec=1000)` base-10 decimal syntax checks, exact comparisons, `10^k` USD scaling, and `halfEven` / `halfUp` / `truncate` rounding.                                                                         |
| `claimlint_ref/time_semantics.py`    | Timezone-independent proleptic Gregorian nanosecond integer arithmetic over `-271821-04-20T00:00:00Z .. +275760-09-13T00:00:00Z`, rejecting `:60` leap seconds.                                                              |
| `claimlint_ref/validation.py`        | Fail-closed Draft 2020-12 JSON Schema subset validator (`SUPPORTED_SCHEMA_KEYWORDS` allowlist + `UnsupportedSchemaKeywordError`) over `schemas/v1/` with ASCII ECMA-262 anchors plus all `CL001`–`CL003` cross-field checks. |
| `claimlint_ref/canonical.py`         | UTF-16BE (`utf-16-be`) object key ordering, canonical JSON, input/result SHA-256 digests matching `canonical/v1/vectors.json`.                                                                                               |
| `claimlint_ref/evidence.py`          | Visibility cutoff (`<= cutoff`), `availableAt >= publishedAt`/`occurredAt` integrity, same-ID conflict checks, and fixed-point alias coalescing.                                                                             |
| `claimlint_ref/resolver.py`          | Independent Python V1 settlement resolver implementing documented global passes, replacement chains, contingencies, revisions, and finality.                                                                                 |
| `claimlint_ref/protocol.py`          | Deterministic single-line JSONL stdin/stdout IPC server for differential testing.                                                                                                                                            |

## Cross-Language Canonical Identity Vectors (`canonical/v1/`)

[`canonical/v1/vectors.json`](../canonical/v1/vectors.json) provides shared cross-language identity fixtures verifying byte-identical canonical JSON and SHA-256 hashes across TypeScript ([`test/canonical.test.ts`](../test/canonical.test.ts), [`test/canonical-edges.test.ts`](../test/canonical-edges.test.ts)) and Python (`reference/python/tests/test_canonical.py`):

- Empty keys/strings (`""`) and UTF-16 code-unit key sorting (including supplementary Unicode characters vs BMP code points).
- Nested object canonicalization, array order preservation, explicit `null` vs omitted keys, and source-array/UTC-offset invariance.
- Large decimals exceeding `2^53`, offset-normalized duplicate coalescing vs same-ID conflicts, and `engineVersion`-invariant resolution digests.

## Differential Harness (`adversarial/differential.ts`)

`adversarial/differential.ts` runs both engines on un-prefiltered generated worlds (including exact comparator-tie, signed/unsigned half-tie rounding, USD scale-crossing, and clean revision/alias boundary regimes) across all 15 `DIFFERENTIAL_CATEGORIES` and stateful lifecycle checkpoints from [`adversarial/stateful.ts`](../adversarial/stateful.ts):

- **Strict failure detection:** fails immediately on any mismatch in `claimSchemaValid`, `claimValid`, `issueCodes`, `evidenceSchemaValid`, `contextSchemaValid`, canonical input/result digests, or normalized semantic output, as well as subprocess crashes or stderr/protocol errors (`DifferentialProtocolError`).
- **Automated minimization & replay:** `shrinkDisagreement()` delta-debugs failing inputs (observations, events, sources, optional policies, strike literals) and writes replayable JSON counterexample artifacts when `--artifact-dir` is specified.
- **CI vs deep modes (seed `20261128`):**
  - CI default: `2,000` snapshots + `150` stateful lifecycles (`396` unique checkpoints) — `0` mismatches.
  - Deep (`--deep` or `CLAIMLINT_DEEP=1`): `25,000` snapshots + `800` stateful lifecycles (`1,855` unique checkpoints across all 10 checkpoint tags) — `0` mismatches.

## Targeted Differential Corpus & Mutation Audit (`adversarial/differential-targets.ts`, `adversarial/differential-mutations.ts`)

To measure whether cross-language differential verification reliably catches broken settlement implementations on pure normative semantic/validation/digest outputs (without counting compile errors, runtime crashes, `trace`, or `engineVersion` diffs as kills), [`adversarial/differential-mutations.ts`](../adversarial/differential-mutations.ts) exercises all 35 TypeScript mutants in [`mutation/v1/manifest.json`](../mutation/v1/manifest.json) against cached unmutated Python outputs across conformance vectors, CI generated snapshots, stateful checkpoints, and the `34`-case non-conformance targeted edge corpus in [`adversarial/differential-targets.ts`](../adversarial/differential-targets.ts):

- Initial Milestone 3 differential fuzzing exposed 3 randomized generator blind spots (`CMP003`, `ROUND001`, `UNIT001`; `32 / 35` killed).
- After systematic boundary-regime enrichment in `generateDifferentialSnapshots` and targeted edge verification in the Milestone 3 Closure Pass:
  - **`35 / 35` mutants killed overall** (`0` survived, `0` errored, `0` crashes, `0` baseline mismatches across all `34` targeted cases).
  - **`35 / 35` killed by generated `snapshots+stateful` alone** (all 3 prior survivors—`CMP003`, `ROUND001`, `UNIT001`—now caught cleanly by the generator).
  - **`35 / 35` killed by the targeted differential corpus alone** with explicit per-mutant `[TS baseline | PY baseline -> mutated TS]` audit output.
  - **`11 / 11` non-conformance Milestone-2 mutants caught** (`AUTH002`, `AUTH004`, `AUTH005`, `FIN003`, `FIN004`, `REV004`, `REV005`, `TIME005`, `TIME006`, `UNIT001`, `VAL004`).

## Commands

```sh
python -B reference/python/run_tests.py          # 39 Python unit, property subset, boundary, fail-closed schema, canonical, and protocol tests
python -B reference/python/run_conformance.py    # 29/29 normative V1 conformance vectors against Python reference
pnpm test                                        # 174 TS unit, property, oracle, canonical, targeted differential, stateful, and Impact tests
pnpm run test:differential                       # Bounded CI differential suite (2,000 snapshots + 150 stateful runs)
pnpm tsx adversarial/differential.ts --deep      # Deep differential suite (25,000 snapshots + 800 stateful runs)
pnpm run test:mutations:diff                     # Exercise all 35 TS semantic mutants against unmutated Python across generated + targeted corpora
```

## Scope & Limitations

Passing differential verification demonstrates empirical agreement between two independent implementations across the executed conformance vectors, generated snapshots, targeted edge cases, and bounded stateful lifecycles. It is **not** a formal equivalence proof, does not cover `trace` field equivalence beyond normative `SemanticResolution` fields, and does not certify legal enforceability or financial adequacy.

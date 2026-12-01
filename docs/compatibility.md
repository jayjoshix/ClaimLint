# Versioning and compatibility

ClaimLint separates package release identity, specification schema, and
conformance vectors so independent implementations and downstream tools know
what is stable.

## Version surfaces

| Surface                    | Current value | Location                                                          | Meaning                                                                                 |
| -------------------------- | ------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Package version            | `0.1.1`       | [`package.json`](../package.json)                                 | npm package release version.                                                            |
| Engine version             | `0.1.1`       | `ENGINE_VERSION` in `ResolutionResult`                            | Implementation version emitted in runtime results and `CheckReport`.                    |
| `ClaimSpec` schema version | `1.0`         | `schemaVersion` + [`schemas/v1/`](../schemas/v1)                  | Structural and semantic contract version for claims, evidence, and evaluation contexts. |
| Conformance corpus version | `1.0`         | [`conformance/v1/manifest.json`](../conformance/v1/manifest.json) | Immutable-style semantic test suite version for V1 behavior.                            |

Result and trace objects do not carry a separate format-version field; their
normative structure is governed by the `1.0` contract and `ENGINE_VERSION`.

## What counts as semantic behavior

The following are **semantic behavior** governed by `ClaimSpec` `1.0` and the
`1.0` conformance corpus:

- `status` (`YES`, `NO`, `PENDING`, `REVIEW_REQUIRED`, `UNDEFINED`, `INVALID_SPEC`)
- `terminal` (`true` only for `YES` and `NO`)
- `payout` (`{ currency: "USD", amount }` when `terminal` is `true`, omitted otherwise)
- `reviewProcessId` (present when `status === "REVIEW_REQUIRED"` and `policies.dispute` is set)
- `reasonCodes` (array containing the single primary reason code selected by V1 evaluation precedence; array order is preserved in canonical JSON and digests)
- `evidenceUsed` (deduplicated, lexicographically sorted IDs)
- Static validation accept/reject decisions (`validateClaim`) and `CL001`–`CL003` issue classification
- Canonical content identities (`digestClaimSpec`, `digestEvidenceSet`, `digestEvaluationContext`, `digestResolutionResult`)

### Reason-Code Ordering and Primary Code Selection (V1 Contract)

In V1, every `ResolutionResult` emits a **single primary reason code** (`reasonCodes.length === 1`), selected deterministically by the normative observable evaluation precedence in [`architecture.md`](architecture.md). Because `reasonCodes` is hashed as an **ordered JSON array** in `digestResolutionResult` (unlike `evidenceUsed`, which is deduplicated and sorted by UTF-16 code unit), array order is part of the frozen V1 canonical identity contract and is **not** re-sorted. Any future major version introducing multi-code `reasonCodes` arrays will explicitly decide between normalized sorting and precedence-ordered arrays alongside a schema/corpus version update.

### Normative vs. Reference Artifacts

- **Normative V1 specification:** [`schemas/v1/`](../schemas/v1), [`conformance/v1/`](../conformance/v1), [`canonical/v1/`](../canonical/v1), [`schema.md`](schema.md), [`compatibility.md`](compatibility.md), [`conformance.md`](conformance.md), and runtime semantic rules in [`architecture.md`](architecture.md).
- **Reference / diagnostic artifacts:** [`reference/python/`](../reference/python) (independent Python reference resolver used for cross-language differential testing), [`reference-implementation.md`](reference-implementation.md), [`reference-disagreements.md`](reference-disagreements.md), diagnostic `TraceStep` streams, and `engineVersion`. If explanatory notes diverge from machine-readable V1 fixtures, normative docs and `conformance/v1/` govern V1 compatibility.

The following are **diagnostic / implementation details** and are not frozen
for cross-implementation compatibility:

- `engineVersion` strings
- Human-readable `message`, `summary`, `explanation`, and `remediation` prose
- `trace` step ordering, exact intermediate diagnostic step sequences, and `SPEC_ISSUE` prose messages
- `fast-check` shrink paths and `CheckReport` text formatting

## Backward compatibility rules

### Compatible changes (no `schemaVersion` or `corpusVersion` bump)

- Bug fixes that align an implementation with documented V1 semantics without breaking existing conforming cases (within the same `corpusVersion` if the previous behavior was an undocumented defect, or alongside a minor/patch `engineVersion` release).
- Adding new optional fields to `TraceStep.data` or adding new diagnostic `TraceStep` codes in `trace`.
- Adding new `CheckReport` scenarios or generated properties, or changing `fast-check` shrink paths.
- Clarifying documentation, error prose, or CLI text output formatting.

### Additive code changes

- **Reason codes:** Existing `REASON_CODES` spellings are frozen for `1.0`. Adding a _new_ reason code for a genuinely new error or diagnostic distinction is only compatible if existing `1.0` conformance cases do not change their emitted code; changing an existing case's `reasonCodes` requires a new corpus version (or major version if breaking existing callers).
- **Trace codes:** Trace steps are diagnostic. Adding new trace steps or `data` keys is backward compatible; consumers must not fail on unrecognized diagnostic trace codes or extra `data` properties.

### When a new `schemaVersion` is required

A new `schemaVersion` (e.g. `2.0`) is required for any breaking change to the
input or output schema or core contract model:

- Adding required fields, removing/renaming fields, or narrowing accepted enum/regex values in `ClaimSpecV1`, `EvidenceSet`, or `EvaluationContext`.
- Adding new financial claim types, currencies, units, comparators, or policy keywords that alter the `1.0` grammar.
- Changing decimal syntax, timestamp offset rules, rounding modes, or source authority semantics for existing valid `1.0` specs.

### When a new conformance corpus version is required

A new conformance corpus version (e.g. `conformance/v2/`) is required whenever:

- Expected outputs or canonical digests of existing `conformance/v1/` cases would change.
- A new `schemaVersion` introduces new inputs/outputs not representable in `1.0`.

Adding new additive cases that test previously uncovered `1.0` behavior without
modifying any existing `conformance/v1/` case expectation preserves `1.0`
semantic compatibility (and updates the `v1` manifest).

## JSON Schema vs runtime validation boundaries

The files in [`schemas/v1/`](../schemas/v1) are generated directly from the
runtime Zod schemas in [`src/model.ts`](../src/model.ts) using Draft 2020-12.
Pure JSON Schema enforces object strictness (`additionalProperties: false`),
enums, bounds, canonical decimal syntax (`pattern` + `not: { const: "-0" }`),
and explicit-offset timestamp suffixes.

The following checks are enforced by runtime code (`InstantSchema` /
`validateClaim` / `resolve`) and cannot be expressed solely in JSON Schema:

1. **Instant calendar and leap-second validation:** `Temporal.Instant.from`
   rejects impossible calendar dates (e.g., `2027-02-29T00:00:00Z`) and
   `instant()` rejects `:60` leap seconds before Temporal coercion.
2. **Cross-field `ClaimSpecV1` invariants (`validateClaim`):**
   - unique source IDs, unique positive integer priorities, and at most one replacement per source
   - replacement parent existence and acyclicity (`CL002`, `CL003`)
   - timing monotonicity `observationStart < observationEnd <= publicationDeadline <= determinationAt <= settlementAt` (`CL003`)
   - `reference.reportingPeriod.{start,end}` equality to `timing.{observationStart,observationEnd}` (`CL003`)
   - distinct USD payouts in `[0, 1]` (`CL001`)
   - `policies.dispute` required whenever any policy equals `"review"` (`CL003`)
   - `policies.units = "convertUSD"` allowed only when `reference.unit` is a USD scale (`CL003`)
   - `provenance.retrievedAt` and `provenance.reference` required when `provenance.kind === "normalized-public"` (`CL001`)
3. **Evaluation context ordering:** `settlementAttemptAt <= asOf` is checked by
   `resolve` (returning `UNDEFINED / INVALID_CONTEXT`) and rejected by the CLI
   before resolution.

## Runtime, CI, and Release Compatibility

- **Supported Node.js range:** `package.json` enforces `"node": ">=24.0.0 <27"`
  (`.npmrc` sets `engine-strict=true` and `save-exact=true`). CI validates both
  `ubuntu-latest` and `windows-latest` across supported Node majors plus fresh
  packaged tarball installs under explicit job timeouts.
- **CLI vs. library trust boundary:** The CLI is the hardened hostile-file
  ingestion boundary (regular-file checks, 8 MiB read cap, 512-level nesting
  limit, duplicate JSON object key rejection, and atomic witness output).
  Direct library callers receive already-constructed JavaScript objects and are
  responsible for constraining size/depth and rejecting duplicate keys prior to
  `JSON.parse()`.
- **Operational performance contract for long revision chains:** Frozen V1
  validation permits up to 10,000 observations, and long linked `revises`
  chains incur $O(N^2)$ ancestor validation cost. V1 does not impose an
  arbitrary CLI revision-count rejection that could break valid specs; instead,
  untrusted evidence must run under an external CPU/wall-clock timeout or
  isolated CI job (see [`SECURITY.md`](../SECURITY.md)).
- **Machine-readable output formats:** `ResolutionResult` and `CheckReport`
  carry `engineVersion`; `ProvenanceValidationResult` carries
  `provenanceVersion: "1.0"`; `ImpactAnalysisReport` and `ImpactWitnessV1`
  carry `formatVersion: "1.0"`. Breaking field removals or incompatible CLI JSON
  schema changes bump the corresponding version surface.
- **Maintained line:** `0.1.x` is the active V1 release line with frozen
  ClaimSpec `1.0` and Conformance `1.0` semantics. Any non-backward-compatible
  runtime or schema contract change will be introduced in a subsequent major
  contract line without silently altering `1.0` conformance digests.

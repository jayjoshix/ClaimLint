# Conformance specification and corpus guide

This document explains how an independent implementation in any programming
language can validate ClaimLint `1.0` inputs, compute canonical content
identities, and verify agreement against the published conformance corpus.

## What conformance means (and does not mean)

Passing the ClaimLint conformance corpus demonstrates **only** that an
implementation produces the same canonical digests and semantic resolution
outcomes (`status`, `terminal`, `payout`, `reviewProcessId`, `reasonCodes`,
`evidenceUsed`) as ClaimLint V1 on the published corpus vectors.

Conformance passing does **not** prove:

- mathematical absence of bugs or formal verification
- legal enforceability or regulatory compliance of a financial contract
- that any real-world contract is fully or faithfully modeled by V1
- cryptographic authenticity of evidence or operational security

## Corpus directory format

The V1 corpus lives under [`conformance/v1/`](../conformance/v1):

```text
conformance/v1/
  manifest.json
  <case-id>/
    claim.json
    evidence.json
    context.json
    expected.json
```

`manifest.json` declares `corpusVersion` (`"1.0"`), `schemaVersion` (`"1.0"`),
and an array of `{ id, category, path }` entries. Each `<case-id>` is a lowercase
hyphenated identifier matching its directory name.

`expected.json` contains:

- `corpusVersion`, `id`, `category`, `description`
- `validation`: booleans `claimSchemaValid`, `claimValid`, `evidenceSchemaValid`, `contextSchemaValid`, and optional `expectedIssueCodes` (e.g. `["CL003"]` for `INVALID_SPEC` cases)
- `digests`: expected SHA-256 hex digests (`claimSpec`, `evidenceSet`, `evaluationContext`, `semanticResolution`), where invalid inputs have `null` for that input's contract digest
- `resolution`: normative expected semantic output (`status`, `terminal`, optional `payout`, optional `reviewProcessId`, `reasonCodes`, `evidenceUsed`)

## Public JSON Schemas

Machine-readable JSON Schemas (Draft 2020-12) are checked into
[`schemas/v1/`](../schemas/v1):

- [`claim-spec.schema.json`](../schemas/v1/claim-spec.schema.json)
- [`evidence-set.schema.json`](../schemas/v1/evidence-set.schema.json)
- [`evidence-observation.schema.json`](../schemas/v1/evidence-observation.schema.json)
- [`world-event.schema.json`](../schemas/v1/world-event.schema.json)
- [`evaluation-context.schema.json`](../schemas/v1/evaluation-context.schema.json)
- [`resolution-result.schema.json`](../schemas/v1/resolution-result.schema.json)
- [`trace-step.schema.json`](../schemas/v1/trace-step.schema.json)
- [`check-report.schema.json`](../schemas/v1/check-report.schema.json)
- [`finding.schema.json`](../schemas/v1/finding.schema.json)
- [`property-check-result.schema.json`](../schemas/v1/property-check-result.schema.json)
- [`scenario-result.schema.json`](../schemas/v1/scenario-result.schema.json)
- [`validation-issue.schema.json`](../schemas/v1/validation-issue.schema.json)

See [compatibility](compatibility.md#json-schema-vs-runtime-validation-boundaries)
for the runtime cross-field and timestamp rules not expressible in JSON Schema.

## Canonicalization and digest algorithm

All canonical content digests compute lowercase 64-character hex **SHA-256**
over UTF-8 bytes of `canonicalJson(normalizedObject)`:

1. **Canonical JSON encoding:**
   - Primitives (`string`, `number`, `boolean`, `null`): standard JSON encoding.
   - Arrays: element order preserved (`[elem0,elem1,...]`, no extra whitespace).
   - Objects: keys sorted lexicographically by UTF-16 code-unit order (`a < b ? -1 : a > b ? 1 : 0`); entries with `undefined` values omitted; no extra whitespace (`{"a":1,"b":2}`).
2. **Timestamp normalization before hashing:**
   - Every valid instant string is normalized to canonical UTC ISO-8601 (`...Z`, trimming trailing zero fractional seconds as `Temporal.Instant.toString()` does).
   - Offset-equivalent timestamps (e.g. `2027-01-20T05:30:00+05:30` and `2027-01-20T00:00:00Z`) canonicalize to the same identity.
3. **Per-object normalization rules:**
   - **`ClaimSpecV1` (`digestClaimSpec`):** Requires a valid claim (`validateClaim`). Normalizes instants and sorts `sources` ascending by integer `priority` (tie-breaking by `id`). Invalid specs have no contract digest (`null` in corpus expectations).
   - **`EvidenceSet` (`digestEvidenceSet`):** Requires schema-valid `EvidenceSet`. Normalizes instants and defaults omitted `events` to `[]`. Deduplicates exact identical canonical elements (same `canonicalJson`) and sorts `observations` and `events` ascending by `(id, canonicalJson(item))`. Conflicting payloads sharing an `id` are preserved (not collapsed), while equivalent payloads under _different_ ingestion IDs remain distinct at the spec-independent `EvidenceSet` level.
   - **`EvaluationContext` (`digestEvaluationContext`):** Requires schema-valid `EvaluationContext`. Normalizes `asOf` and optional `settlementAttemptAt` to UTC ISO-8601. Note: `{ asOf }` and `{ asOf, settlementAttemptAt: asOf }` remain distinct identities even though both yield the same `decisionAt`.
   - **`SemanticResolution` (`digestResolutionResult`):** Hashes only the normative semantic fields:
     - `status`
     - `terminal`
     - `payout` (only when defined)
     - `reviewProcessId` (only when defined)
     - `reasonCodes` (array order preserved)
     - `evidenceUsed` (deduplicated and sorted ascending by UTF-16 lexical order)
   - **`Trace` (`digestTrace`):** Engine-diagnostic hash over `TraceStep[]` preserving step order and sorting `step.data` object keys. Not part of cross-implementation semantic conformance.
   - **`CheckReport` (`digestCheckReport`):** Engine-and-seed-bound hash over the full `CheckReport` (which contains `specDigest` of the input claim, never its own digest).

No object's canonical digest ever depends on a field containing that same digest.

## Semantic comparison rules

Independent implementations MUST match on every field of `expected.resolution`
and `digests.semanticResolution`:

- `status`: exact match among `YES`, `NO`, `PENDING`, `REVIEW_REQUIRED`, `UNDEFINED`, `INVALID_SPEC`.
- `terminal`: `true` iff `status` is `YES` or `NO`.
- `payout`: `{ currency: "USD", amount: "<canonical-decimal>" }` iff `terminal === true`.
- `reviewProcessId`: exact string iff `status === "REVIEW_REQUIRED"` and `policies.dispute` is configured.
- `reasonCodes`: exact ordered array of stable reason codes from the [reason code registry](schema.md#reason-and-trace-code-registry). Currently V1 emits a single primary reason code per resolution; order is preserved rather than sorted.
- `evidenceUsed`: exact sorted array of IDs (observations and/or supporting world events).
- `INVALID_SPEC`: `claimValid` must be `false`, `validateClaim` issue codes (deduplicated/sorted) must match `validation.expectedIssueCodes` when provided, and `resolve` must return `status: "INVALID_SPEC"`, `terminal: false`, `reasonCodes: ["SPEC_INVALID"]`, `evidenceUsed: []`.

### Stable vs implementation-specific behavior

- **Semantically stable:** `status`, `terminal`, `payout`, `reviewProcessId`, `reasonCodes` (V1 emits one primary code; canonical digests preserve array order), `evidenceUsed` (deduplicated and sorted by UTF-16 code unit), canonical digests (`claimSpec`, `evidenceSet`, `evaluationContext`, `semanticResolution`), and `CL001`–`CL003` static issue codes.
- **Implementation-specific (not checked for cross-language equality):** `engineVersion`, `trace` step sequence and `SPEC_ISSUE` error messages, and CLI human-readable prose.
- **Schema validator scope for independent implementations:** Custom or embedded JSON Schema validators (such as the zero-dependency Python reference validator in [`reference/python/`](../reference/python)) only need to support the Draft 2020-12 keyword subset exercised by [`schemas/v1/`](../schemas/v1), provided they **fail closed** (raise/reject rather than silently ignore) if any unsupported schema keyword or type is encountered.
- **Normative vs reference boundary:** [`schemas/v1/`](../schemas/v1), [`conformance/v1/`](../conformance/v1), [`canonical/v1/`](../canonical/v1), [`schema.md`](schema.md), [`compatibility.md`](compatibility.md), [`conformance.md`](conformance.md), and the settlement rules in [`architecture.md`](architecture.md) define the normative V1 contract; `reference/python/` and differential test artifacts are verification harnesses.

## Running the conformance corpus

From the repository (or an installed `claimlint` package):

```sh
pnpm build
pnpm claimlint conformance
pnpm claimlint conformance --case source-precedence
pnpm --silent claimlint conformance --json
```

Exit codes:

- `0`: all selected cases pass
- `1`: one or more cases fail semantic or digest verification
- `2`: invalid CLI flags, unknown `--case`, or malformed corpus manifest/files

## Consuming a vector in another language (pseudocode)

```text
manifest = parse_json("conformance/v1/manifest.json")
for entry in manifest.cases:
  dir = "conformance/v1/" + entry.path
  claim_raw    = parse_json(dir + "/claim.json")
  evidence_raw = parse_json(dir + "/evidence.json")
  context_raw  = parse_json(dir + "/context.json")
  expected     = parse_json(dir + "/expected.json")

  if expected.validation.claimValid:
    assert sha256(canonical_json(normalize_claim(claim_raw))) == expected.digests.claimSpec
  if expected.validation.evidenceSchemaValid:
    assert sha256(canonical_json(normalize_evidence(evidence_raw))) == expected.digests.evidenceSet
  if expected.validation.contextSchemaValid:
    assert sha256(canonical_json(normalize_context(context_raw))) == expected.digests.evaluationContext

  actual = my_resolve(claim_raw, evidence_raw, context_raw)
  semantic = {
    status: actual.status,
    terminal: actual.terminal,
    payout: actual.payout,                 // omit if absent
    reviewProcessId: actual.reviewProcessId, // omit if absent
    reasonCodes: actual.reasonCodes,
    evidenceUsed: sort_unique(actual.evidenceUsed),
  }
  assert semantic == expected.resolution
  assert sha256(canonical_json(semantic)) == expected.digests.semanticResolution
```

## Adding cases and versioning the corpus

1. New cases covering previously untested `1.0` rules without changing any existing `conformance/v1/` case expectation may be added as new directories under `conformance/v1/<case-id>/` and registered in `conformance/v1/manifest.json`.
2. Any change that alters an existing `conformance/v1/` case's expected `resolution`, `validation`, or `digests` requires creating a new corpus version directory (e.g. `conformance/v2/`).

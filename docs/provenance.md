# ClaimLint Provenance Bindings (`ProvenanceManifestV1`)

ClaimLint provenance manifests make the origin of normalized [`ClaimSpecV1`](schema.md) semantics independently inspectable without altering ClaimLint's deterministic runtime settlement core.

## Separation of Concerns

```text
Source Documents (rulebooks, filings, specs)
        │
        ├─[external normalization / review]─▶ ProvenanceManifestV1 (`claimSpecDigest`)
        │                                             │
        ▼                                             ▼
   ClaimSpecV1 ─────────────────────────────▶ claimlint provenance verify
        │
        ▼
Deterministic Resolver & Adversarial Checker (`check` / `resolve`)
```

- `ClaimSpecV1` and `digestClaimSpec` remain unchanged (`schemaVersion: "1.0"`).
- `ProvenanceManifestV1` (`provenanceVersion: "1.0"`) lives alongside a claim in a standalone manifest and binds via `claimSpecDigest`.
- The resolver never fetches URLs, parses prose, reads source documents, or consults provenance excerpts.

## Document Verification Modes

Every entry in `documents[]` explicitly distinguishes external citation from local byte verification:

| Mode               | Required Fields                               | Disallowed Fields            | Guarantee                                                                                                                                                                                                       |
| ------------------ | --------------------------------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `referenced`       | `sourceUri` (`http(s)://` or `urn:`)          | `localPath`, `contentDigest` | Records external source identity & locator metadata only; does **not** fetch, hash, authenticate, or establish freshness or legal authority (`REFERENCED_ONLY`).                                                |
| `content-verified` | `localPath`, `contentDigest` (64-hex SHA-256) | —                            | Verifies raw local bytes of a regular, non-symlink file inside `--root` match `contentDigest` (`VERIFIED`); does **not** establish publisher authenticity, freshness, legal authority, or semantic correctness. |

Path resolution rejects empty paths, backslashes, URLs, `.` / `..` segments, control characters, trailing spaces/dots on path segments, symlinks, paths escaping `--root` via `realpath`, non-regular files, and files over `16 MiB`. Duplicate `id`s, duplicate `localPath`s, and duplicate `sourceUri`s across document entries are rejected fail-closed.

## Bindings, Locators, and Derivation Taxonomy

Each `bindings[]` entry maps a non-empty RFC 6901 JSON Pointer (`claimPath`, e.g. `/condition/strike`) to a declared `documentId` and a non-empty `ProvenanceLocator` (`section`, `heading`, `table`, `page`, `paragraph`, `lineStart`/`lineEnd`, `uriFragment`, or `jsonPointer`):

- **`DIRECT`**: Source clause states the term directly with minimal transcription (e.g. exact numeric strike or named comparator).
- **`NORMALIZED`**: Syntactic/canonical mapping into ClaimSpecV1 form (e.g. slug identifiers, ISO-8601 UTC formatting, decimal trailing-zero normalization).
- **`DERIVED`**: Deterministic mechanical derivation from multiple explicitly cited facts (e.g. combining operator + tie rule into `>=`, computing UTC closing midnight from stated rulebook cutoffs).
- **`POLICY_INTERPRETATION`**: Human interpretive judgment where source text leaves discretion or ambiguity; requires an explicit non-empty `interpretationNote`.

Optional `excerpt` strings are bounded (`<= 500` chars) and strictly **non-authoritative**: verification never infers semantics from excerpts.

## Unmodeled Source Rules (`unsupportedRules`)

When a real source document contains clauses outside ClaimSpecV1 (such as per-trade-date fallback composition, conditional void/collateral return, or post-settlement discretionary override), `unsupportedRules[]` records each omitted clause with its `documentId`, `locator`, `reason` enum (`OUT_OF_SCOPE_V1`, `GOVERNANCE_DISCRETION`, `QUALITATIVE_CONDITION`, `MULTI_OUTCOME`, `SERIES_AGGREGATION`, `CUSTOM_FORMULA`, `MANUAL_OVERRIDE`), and `claimImpact`.

## Canonical Identity and Coverage Analysis

`digestProvenanceManifest(manifest)` hashes the canonical JSON of `ProvenanceManifestV1` after deterministically sorting `documents` (by `id`), `bindings` (by canonical `(claimPath, documentId, derivation, locator, ...)` tuple), and non-empty `unsupportedRules` (by `id`), using normalized POSIX `localPath`s and excluding any self-referential manifest hash field.

`analyzeProvenanceCoverage(claim, manifest)` partitions active vs optional V1 fields into:

- **`boundFields`**: Required or present ClaimSpec leaf fields with an exact matching `claimPath` binding (parent container pointers such as `/policies` or `/sources/0` do not satisfy child leaf requirements).
- **`unboundFields`**: Required or present ClaimSpec leaf fields lacking provenance bindings.
- **`notApplicableFields`**: Optional V1 fields absent from the claim (for example optional `rounding`, `dispute`, or `sources[i].replaces`).

## CLI Usage & Validation Limits

```sh
claimlint provenance verify <claim-file> <manifest-file> [--strict] [--allow-draft] [--root <dir>] [--format text|json]
```

- **Standard mode**: requires valid `ClaimSpecV1`, valid `ProvenanceManifestV1`, exact `claimSpecDigest`, valid resolving JSON Pointers, unique/consistent documents and bindings, and local byte digest verification for all `content-verified` entries.
- **`--strict`**: additionally enforces `ClaimSpecV1` validity (rejects drafts) and `0` `unboundFields`.
- **`--allow-draft`**: permits auditing incomplete draft files (such as `examples/real/prophetx-gemini-nov2026-100m/claim.draft.json`) using canonical draft JSON SHA-256 (`digest(rawDraft)`), while keeping `--strict` failing (`PROV_W001`, exit `1`).

**Honest Trust Boundary:** Automated verification guarantees structural, referential, pointer, coverage, and local byte-hash integrity. It **cannot** verify whether a human translator accurately interpreted legal prose (for example, mislabeling a genuine `POLICY_INTERPRETATION` choice as `DIRECT`, or copying an incorrect excerpt text). Human review of `POLICY_INTERPRETATION` notes, `unsupportedRules`, and cited source clauses remains indispensable.

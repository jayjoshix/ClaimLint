# ClaimLint

[![CI](https://github.com/jayjoshix/ClaimLint/actions/workflows/ci.yml/badge.svg)](https://github.com/jayjoshix/ClaimLint/actions/workflows/ci.yml)
![Node 24-26](https://img.shields.io/badge/node-24--26-339933)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

**Adversarial verification for financial settlement semantics.**

ClaimLint stress-tests externally resolved binary financial claims against adversarial evidence, source failures, revisions, timing boundaries, and policy gaps. JSON schemas check whether fields have valid types; ClaimLint executes the rules to find edge histories that break determinism, finality, or completeness, and lets you compare two settlement-rule versions side by side.

---

## Hero example: catching a semantic rule regression

Suppose an amended settlement spec makes two changes ([v1](examples/impact/claim-v1.json) -> [v2](examples/impact/claim-v2.json)):

- **OLD RULE:** corrections accepted until settlement (`latestUntilSettlement`), rounding `halfUp`
- **NEW RULE:** corrections freeze at determination (`freezeAtDetermination`), rounding `halfEven`

Run **ClaimLint Impact** against both files:

```sh
corepack pnpm claimlint impact examples/impact/claim-v1.json examples/impact/claim-v2.json
```

Actual CLI output, abbreviated (exit code `1` signals `DIFFERENCE_FOUND`, not a process error):

```text
SEMANTIC DIFFERENCE FOUND
Primary impact: TERMINALITY_CHANGE

Old result: NO (terminal=true, payout=0 USD, CONDITION_EVALUATED)
New result: REVIEW_REQUIRED (terminal=false, reviewProcessId=meridian-panel-v1, MISSING_DATA_REVIEW)

Distinguishing history (1-minimal-under-configured-shrink-passes):
  1. primary-feed publishes 99 available at 2027-05-10T00:00:01Z

Relevant for this witness:   /policies/corrections ("latestUntilSettlement" -> "freezeAtDetermination")
Irrelevant for this witness: /policies/rounding
```

Same shared evidence, different settlement rules, different result. ClaimLint synthesizes a single report arriving 1 second after `determinationAt` (`2027-05-10T00:00:00Z`)—turning a terminal **`NO`** payout into a non-terminal **`REVIEW_REQUIRED`**—and isolates `/policies/corrections` from the unrelated `/policies/rounding` edit.

---

## Why ClaimLint exists

Ordinary unit and fixture tests verify cases you already thought to write:

- **Fixture tests ask:** _does this known input produce the expected result?_
- **`claimlint check` asks:** _what adversarial evidence state did these rules omit or resolve inconsistently?_
- **`claimlint impact` asks:** _what small shared evidence history makes two rule versions behave differently?_

ClaimLint combines typed settlement-rule verification, independent cross-language execution, source provenance bindings, and distinguishing-witness synthesis in one offline tool.

---

## What ClaimLint tests

| Real failure mode                            | Settlement dimension            | Example question tested                                                     |
| -------------------------------------------- | ------------------------------- | --------------------------------------------------------------------------- |
| Source A and source B disagree               | **Source authority**            | Does `sourceConflict` enforce integer priority rather than array order?     |
| Source revises its value after determination | **Revision & finality**         | Can a restatement overwrite an already-frozen terminal result?              |
| Data is published on time but retrieved late | **Publication vs availability** | Are both `publishedAt` and `availableAt` checked against explicit cutoffs?  |
| Primary source drops offline                 | **Replacement & fallback**      | Does backup authority activate only on declared predecessor outages?        |
| Observation lands directly on the strike     | **Exact boundaries**            | Does `>` vs `>=` or `halfUp` vs `halfEven` handle exact base-10 arithmetic? |
| No eligible evidence arrives by maturity     | **Policy completeness**         | Does omitted exception handling yield `UNDEFINED` instead of silent `NO`?   |
| Two rule versions look similar on paper      | **Semantic rule changes**       | Does a deadline, calendar, unit, or policy edit alter settlement behavior?  |

Every evaluation produces one of six explicit resolution states:

| Status            | Meaning                                                              |
| ----------------- | -------------------------------------------------------------------- |
| `YES` / `NO`      | Terminal financial determination carrying an exact bounded payout.   |
| `PENDING`         | Explicit evaluation clock is earlier than settlement eligibility.    |
| `REVIEW_REQUIRED` | Contract explicitly routes this state to a named review process.     |
| `UNDEFINED`       | Mature state has no governing rule, or supplied evidence is invalid. |
| `INVALID_SPEC`    | Structural or cross-field contract validation rejects the spec.      |

---

## Quick start

Requires **Node.js 24–26** (`>=24.0.0 <27`) and **pnpm 10.30.3** (`corepack enable`).

```sh
git clone https://github.com/jayjoshix/ClaimLint.git
cd ClaimLint
corepack pnpm install --frozen-lockfile
corepack pnpm run build
```

Run the three core workflows:

```sh
# 1. Resolve one claim cleanly at an explicit timestamp (NO; converts USD_million -> USD_billion and rounds)
corepack pnpm --silent claimlint resolve examples/hardened-demo.json --evidence examples/evidence/exact-strike.json --as-of 2027-02-04T00:00:00Z

# 2. Fuzz a schema-valid spec for missing exception policies (exits 1 on UNDEFINED gaps; compare examples/hardened-demo.json)
corepack pnpm claimlint check examples/broken-demo.json

# 3. Compare two rule versions with source-rule provenance attribution (exits 1 on DIFFERENCE_FOUND)
corepack pnpm claimlint impact examples/impact/claim-v1.json examples/impact/claim-v2.json --old-provenance examples/impact/provenance-v1.json --new-provenance examples/impact/provenance-v2.json --root .
```

See [examples/README.md](examples/README.md) for what each fixture demonstrates. CLI usage details, exit codes, and `claimlint impact replay` are documented in [`docs/impact-analysis.md`](docs/impact-analysis.md).

---

## Verification architecture

ClaimLint separates contractual rules (`ClaimSpecV1`), evidence/world events (`EvidenceSet`), and explicit evaluation clocks (`EvaluationContext`) inside a pure resolver with no I/O or ambient clock access:

```text
ClaimSpecV1
   ↓
Deterministic TypeScript resolver
   ↓
Versioned V1 conformance corpus (schemas/v1 & conformance/v1)
   ↓
Property & stateful adversarial testing
   ↓
Semantic mutation testing
   ↓
Independent Python 3.12 reference implementation
   ↓
Cross-language differential verification
   ↓
Provenance bindings (ProvenanceManifestV1)
   ↓
ClaimLint Impact (witness synthesis, shrinking & replay)
```

- **ClaimSpecV1 & resolver:** Strict JSON schemas, exact base-10 bigint arithmetic, and explicit-offset Temporal instants execute deterministically ([architecture diagram](docs/assets/architecture.svg), [`docs/architecture.md`](docs/architecture.md)).
- **Conformance corpus:** Public Draft 2020-12 schemas and canonical SHA-256 vectors verify exact V1 outcomes across implementations ([`docs/conformance.md`](docs/conformance.md)).
- **Property & stateful testing:** Named failure scenarios, 12 single-state properties (`fast-check`), and stateful command sequences exercise cutoffs, outages, and finality ([`docs/adversarial-testing.md`](docs/adversarial-testing.md)).
- **Semantic mutation testing:** Curated V1 source mutants verify that the test suite fails when critical settlement checks break ([`mutation/v1/`](mutation/v1/manifest.json)).
- **Python reference & differential check:** A zero-dependency Python 3.12 implementation executes the same V1 specification and cross-checks TypeScript on snapshots and lifecycles ([`docs/reference-implementation.md`](docs/reference-implementation.md)).
- **Provenance & Impact:** Standalone manifests map modeled fields to rulebooks with SHA-256 verification, and Impact synthesizes, shrinks, replays, and confirms rule-version witnesses ([`docs/impact-analysis.md`](docs/impact-analysis.md)).

---

## Verification snapshot

Counts verified on the frozen `0.1.1` baseline (`204c405`, seed `20261128` / `20261127`):

| Layer                               | Verified result                                            |
| ----------------------------------- | ---------------------------------------------------------- |
| TypeScript test suite (`pnpm test`) | **174 / 174 passed** (including **13 / 13** Impact tests)  |
| V1 conformance corpus               | **29 / 29 passed** in both TypeScript and Python           |
| Python reference suite              | **39 / 39 passed**                                         |
| Stateful lifecycle fuzzing          | **400 runs**, **17 / 17** categories covered               |
| V1 semantic mutation suite          | **35 / 35 killed** (`0` survived, `100%`)                  |
| Cross-language differential fuzz    | **0 mismatches** (`2,000` CI snapshots, `396` checkpoints) |
| Differential mutation verification  | **35 / 35 killed** (`0` survived, targeted & generated)    |
| Impact Python reference pairs       | **8 / 8 confirmed** (`7` witnesses, `1` no-diff)           |
| Impact-specific mutation suite      | **6 / 6 killed** (`0` survived)                            |

Deep differential verification (`corepack pnpm exec tsx adversarial/differential.ts --deep`) expands this to `25,000` snapshots and `800` stateful lifecycles (`1,855` unique checkpoints verified with `0` mismatches under seed `20261128`).

---

## Provenance and interoperability

### Source-rule provenance

Standalone [`ProvenanceManifestV1`](docs/provenance.md) files bind `ClaimSpecV1` JSON Pointers via `claimSpecDigest` to `referenced` external URIs or `content-verified` local SHA-256 documents plus explicit `unsupportedRules[]`:

```sh
corepack pnpm claimlint provenance verify examples/provenance/synthetic-claim.json examples/provenance/synthetic-provenance.json --strict
```

When manifests are supplied to `claimlint impact`, witness-relevant changes trace directly to their source rule citations:

```text
/policies/corrections
  OLD: examples/impact/rulebook-v1.md, line 19 ("latestUntilSettlement")
  NEW: examples/impact/rulebook-v2.md, line 19 ("freezeAtDetermination")
```

Provenance verifies structural bindings and local byte hashes; it does not establish that cited source text is legally authoritative or faithfully interpreted by human authors.

### Bounded MarketSpec interoperability

ClaimLint includes a deliberately bounded, fail-closed adapter ([MarketSpec mapping](docs/marketspec-interop.md) and [MarketSpec Impact demo](interop/marketspec/impact-demo.ts)) for an aligned subset of [MarketSpec v0.1](https://github.com/sangtrx/marketspec) (`9 / 9` supported cases translated cleanly, `9 / 9` unsupported constructs rejected fail-closed).

Running `corepack pnpm exec tsx interop/marketspec/impact-demo.ts` translates constructed MarketSpec amendments into `ClaimSpecV1` + adapter provenance and confirms **`2 / 2` `REPLAY_CONFIRMED`** Impact witnesses (`tie_behavior` and `revision_policy`). This bounded interoperability demonstration covers only the aligned subset and does not claim full MarketSpec support.

---

## Supported scope and limitations

**ClaimLint V1 (`0.1.1`) is a research-grade offline verifier with frozen core semantics.** It is built for pre-deployment rule stress-testing and amendment impact analysis, not as a live settlement authority.

### Trust model

| ClaimLint does                            | ClaimLint does NOT                          |
| ----------------------------------------- | ------------------------------------------- |
| Validate deterministic ClaimSpec rules    | Decide real-world ground truth              |
| Search adversarial evidence and histories | Fetch external feeds or publisher documents |
| Surface omitted exception policies        | Hold or move funds                          |
| Compare rule versions & shrink witnesses  | Replace an oracle or dispute committee      |
| Replay Impact witnesses deterministically | Interpret arbitrary legal prose             |
| Bind modeled fields to document locators  | Establish universal semantic equivalence    |

### Important status distinction (`claimlint impact`)

- **`NO_SEMANTIC_SPEC_CHANGE`** (`0` search runs): resolver-relevant ClaimSpec V1 projections are identical (e.g., identical specs, cosmetic metadata edits, or reordered `sources[]`).
- **`NO_DIFFERENCE_FOUND_IN_SEARCH`**: semantics differ, but bounded search (`400` snapshot runs + `80` stateful runs by default; `2,500` / `400` with `--deep`) found no distinguishing witness. Passing bounded search is **not** a formal equivalence proof.

### Real-contract research scope

Of 24 public contracts screened ([24-contract survey](docs/real-fixture-candidate-survey.md)), none fit the deterministic ClaimSpec V1 profile completely. Recurring unsupported areas included discretionary governance authority to modify sources, timing, or settlement rules and exceptional non-binary allocations; ClaimLint fails closed rather than inventing semantics for those cases. Intentional incomplete drafts for [Kalshi / Zoom](examples/real/zoom-fy2027-customers-100k.provenance.md) and [ProphetX / Gemini](examples/real/prophetx-gemini-nov2026-100m/provenance.md) remain checked in as `INVALID_SPEC` scope studies. See [`docs/source-archives.md`](docs/source-archives.md) for publisher rights and local archive handling.

---

## Documentation and repository map

| Path                                              | Contents                                                      |
| ------------------------------------------------- | ------------------------------------------------------------- |
| [`docs/`](docs/architecture.md)                   | Architecture, Impact, Provenance, Conformance, Threat Model   |
| [`examples/`](examples/README.md)                 | Synthetic demos, Impact amendment pair, real-contract studies |
| [`schemas/v1/`](schemas/v1)                       | Public Draft 2020-12 JSON Schemas                             |
| [`conformance/v1/`](conformance/v1)               | Versioned V1 conformance corpus and canonical vectors         |
| [`reference/python/`](reference/python/README.md) | Independent zero-dependency Python 3.12 reference resolver    |
| [`SECURITY.md`](SECURITY.md)                      | Vulnerability disclosure and threat-boundary expectations     |

Deep guides: [Architecture](docs/architecture.md) · [Impact analysis](docs/impact-analysis.md) · [Provenance](docs/provenance.md) · [Schema reference](docs/schema.md) · [Conformance](docs/conformance.md) · [Compatibility](docs/compatibility.md) · [Threat model](docs/threat-model.md) · [Adversarial testing](docs/adversarial-testing.md) · [Adversarial review](docs/adversarial-review.md) · [Python reference](docs/reference-implementation.md) · [Reference disagreements](docs/reference-disagreements.md) · [MarketSpec interop](docs/marketspec-interop.md) · [24-contract survey](docs/real-fixture-candidate-survey.md) · [Prior art](docs/prior-art.md).

---

## Development

After installation, all verification runs offline:

```sh
corepack pnpm run lint
corepack pnpm run typecheck
corepack pnpm test
corepack pnpm run build
node dist/cli.js conformance
python -B reference/python/run_tests.py
python -B reference/python/run_conformance.py
corepack pnpm run test:adversarial
corepack pnpm run test:impact:ref
corepack pnpm run test:impact:mutations
```

### Reporting an issue or edge case

Found a settlement edge case or regression? Open an issue containing:

- the `ClaimSpecV1` rule(s)
- the evidence history (`observations`, `events`, `context`)
- expected resolution or impact behavior
- observed output (`seed`, engine version, and `--witness-out` if applicable)

For vulnerabilities affecting live deployments or confidential financial specs, follow [`SECURITY.md`](SECURITY.md).

## Related work and license

CDM and ACTUS model broader financial instruments and lifecycles; ClaimLint targets a narrow offline binary settlement model and implements neither standard ([prior-art notes](docs/prior-art.md)).

Original code and analysis: [Apache 2.0](LICENSE). External publications retain their own rights ([source archive policy](docs/source-archives.md)).

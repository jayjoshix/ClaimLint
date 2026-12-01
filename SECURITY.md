# Security

ClaimLint is a research/security tool for adversarial claim-resolution testing.
A passing report is not a formal proof, legal opinion, or regulatory approval.
Do not rely on this library as the sole authority for moving funds.

Security-relevant issues include incorrect exact arithmetic, use of unavailable
evidence, nondeterministic authority, invalid fallback traversal, false terminal
outcomes, and counterexample/replay failures. See the
[threat model](docs/threat-model.md) for the trust boundary.

For a non-sensitive reproducible issue, open a repository issue with the engine
version, lockfile/runtime version, synthetic ClaimSpec, evidence, explicit
evaluation context, expected and actual results, and seed/path where applicable.
Remove credentials, private contracts, and personal data first.

For a vulnerability involving deployed systems or confidential financial data,
use the repository host's private vulnerability-reporting facility when it is
enabled. If no private channel is published, request one without disclosing
exploit details. This repository does not invent an unmonitored security email
address or promise a response SLA.

The currently maintained development line is `0.1.x`. Dependencies and CI
revisions are pinned by the lockfile and workflow; ordinary tests do not fetch
market data or contact third parties.

## Operational and CI Hardening

- **CLI vs. library trust boundary:** The CLI is the hardened hostile-file
  ingestion boundary. Direct library consumers are responsible for
  constraining and validating the objects they deserialize or construct before
  passing them to ClaimLint APIs (for example, rejecting duplicate JSON object
  keys during raw text parsing, since `analyzeImpact()` and `resolve()` receive
  JavaScript objects after `JSON.parse()` has already discarded duplicates).
- **Process isolation & timeout contract (Option B for $O(N^2)$ revision chains):**
  Treat `claimlint` as an offline single-run CLI or bounded library step inside
  CI, not an unisolated multi-tenant service. When processing untrusted
  evidence, ClaimLint V1 must be executed under an external CPU/wall-clock
  timeout or isolated CI job (enforced in `.github/workflows/ci.yml` via job
  `timeout-minutes`).
  - **Known complexity & measured behavior:** Frozen V1 schemas permit up to
    10,000 observations, while `src/resolver.ts` and
    `reference/python/claimlint_ref/` validate linked `revises` ancestry with
    $O(N^2)$ cost. Controlled measurements for valid linear chains (`N`
    revisions): TS CLI `~1.16 s` (`N=100`), `~3.05 s` (`N=200`), `~6.60 s`
    (`N=500`), and `>20 s` timeout (`N=1000`); Python reference `~0.53 s`
    (`N=100`), `~0.94 s` (`N=200`), `~1.60 s` (`N=500`), and `~3.99 s`
    (`N=1000`).
  - **Disposition:** This is an operational DoS boundary, not a
    settlement-correctness issue. Known $O(N^2)$ revision validation cost;
    current V1 mitigation = process isolation / timeout (mitigated
    operationally, **not** algorithmically fixed); future maintenance
    optimization = memoization preserving exact semantics.
- **CLI file and JSON ingestion limits:** The CLI enforces regular-file checks
  before opening inputs, bounded incremental reads capped at 8 MiB, a 512-level
  JSON nesting bound prior to `JSON.parse`, strict rejection of duplicate JSON
  object keys (including `\uXXXX` and surrogate-pair aliases), and
  root-contained local document verification under `provenance verify --root` /
  `impact --root`.
- **Safe witness emission:** `claimlint impact --witness-out` refuses symlink
  and non-regular targets and writes atomically via a same-directory temporary
  file (`O_EXCL`) and rename so existing artifacts are not left truncated on
  interruption.
- **Supply-chain verification:** Verify dependencies with
  `corepack pnpm install --frozen-lockfile --offline`,
  `corepack pnpm audit --prod --audit-level=low`, and
  `corepack pnpm audit --audit-level=low`. Runtime dependencies
  (`@js-temporal/polyfill`, `fast-check`, `zod`) and current `eslint` /
  `typescript-eslint` dev tooling resolve zero known advisories cleanly under
  the lockfile.

## Future Maintenance Plan: Revision-Chain Memoization

Any future non-frozen maintenance change to eliminate the $O(N^2)$ `revises`
ancestor re-validation overhead must memoize validated revision ancestry
without changing any V1 contract behavior. Required equivalence invariants:

- Identical `ResolutionResult`, `status`, `payout`, `reasonCodes`, and `trace`
  ordering
- Identical validation/error precedence across degenerate or multi-branch chains
- Identical revision legality, source authority behavior, and canonical identity

Required verification gates before landing such an optimization: existing V1
conformance (`29/29`), all unit/regression tests, a targeted revision-graph
corpus, stateful lifecycle fuzzing (`test:stateful`), mutation testing
(`test:mutations`), TS/Python differential verification (`test:differential`),
large-chain before/after benchmarks, and exact old-vs-new output comparison.

# Synthetic Freight Revenue Contract Specification (Meridian Q4 2026)

This fictional rulebook is authored solely as an offline ClaimLint provenance demonstration.

## Section 1: Contract Identity and Reference Metric

- Contract identifier: `meridian-freight-q4-2026`
- Contract title: `Meridian Q4 2026 Freight Net Revenue >= $450.5m`
- Contract description: `Synthetic Q4 freight revenue threshold contract binding every semantic field to this local rulebook while leaving Rule 6.1 clearing suspension explicitly outside ClaimSpecV1.`
- Entity: `Meridian Logistics Corp. (fictional)` (`entityId: meridian-logistics`)
- Metric: `Freight Net Revenue` (`metricId: freight-net-revenue`, `definitionId: freight-net-revenue-v2`)
- Metric definition: `Consolidated external freight transportation net revenue for Q4 2026 under Meridian fictional accounting policy v2, excluding fuel surcharges.`
- Reporting unit: `USD_million` (strict base-10 millions of US dollars).
- Reporting period (`FY2026-Q4`): `2026-10-01T00:00:00Z` through `2027-01-01T00:00:00Z` under calendar `meridian-fiscal-2026`.

## Section 2: Settlement Condition and Binary Payout

- Settlement threshold: the contract pays `YES` if reported Freight Net Revenue is **at least `$450.5` million** (`>= 450.5`), otherwise `NO`.
- Binary payout currency: `USD`.
- Ordinary settlement payout amounts: `$1` for `YES`, `$0` for `NO`.

## Section 3: Authorized Sources and Precedence

1. Priority 1 (`issuer-release`): Meridian quarterly earnings release (`https://example.invalid/meridian/q4-2026-release`).
2. Priority 2 (`filing-registry`): Public financial filing registry (`https://example.invalid/meridian/q4-2026-filing`).
3. Priority 3 (`backup-feed`): Designated contingency wire feed (`https://example.invalid/meridian/backup-feed`), authorized specifically to replace `issuer-release` when unavailable.

## Section 4: Settlement Schedule

- Observation window start: `2026-10-01T00:00:00Z`
- Observation window end: `2027-01-01T00:00:00Z`
- Publication deadline: closing midnight after January 31 UTC (`2027-02-01T00:00:00Z`), determination date `2027-02-05T00:00:00Z`, and earliest settlement date `2027-02-07T00:00:00Z`.
- Timezone normalization: all contract dates without explicit offsets are interpreted as UTC instant boundaries (`POLICY_INTERPRETATION`).

## Section 5: Settlement Policies and Dispute Resolution

- Missing data, metric discontinuation, definition drift, calendar change, corporate action, and provisional figures: each must suspend automated resolution and refer to the Meridian Review Panel (`review`).
- Late publications: accept reports published before `determinationAt` (`acceptUntilDetermination`).
- Source conflicts: resolve strictly in declared priority order (`precedence`); backup substitution applies automatically when primary outage occurs (`fallback`).
- Corrections and restatements: freeze accepted evidence at the determination instant (`freezeAtDetermination`).
- Units and rounding: accept compatible USD denomination conversions (`convertUSD`) and round observed figures to `2` decimal places using banker's half-even rounding (`halfEven`).
- Review panel (`meridian-arb-panel-v1`): Two independent officers inspect the frozen evidence set and issue a written settlement memorandum (`https://example.invalid/meridian/review-panel-v1`).

## Section 6: Out-of-Scope Clearing Suspension Provision

- Rule 6.1 (Unsupported in V1): If a market-wide interbank USD clearing moratorium is declared between determination and settlement, the Exchange Committee may suspend cash delivery indefinitely without paying either YES or NO until clearing resumes.

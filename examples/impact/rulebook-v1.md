# Meridian Settlement Rulebook v1 (Synthetic Amendment Baseline)

This synthetic rulebook defines baseline settlement terms prior to the determination-freeze amendment.

## Section 1: Contract Identity & Condition

- Identifier: `meridian-amendment-2027-q1` (`entityId: meridian`, `metricId: freight-volume`, `definitionId: freight-vol-v1`, `USD_million`)
- Period: `2027-Q1` (`2027-01-01T00:00:00Z` to `2027-04-01T00:00:00Z`, `meridian-fiscal`)
- Condition: settles YES when Freight Volume `> 100` USD_million, paying USD `1` (`0` for NO).
- Sources: priority 1 `primary-feed`; priority 2 `secondary-feed`; priority 3 `backup-feed` replacing `primary-feed`.

## Section 2: Clocks

- `observationStart`: `2027-01-01T00:00:00Z`, `observationEnd`: `2027-04-01T00:00:00Z`
- `publicationDeadline`: `2027-05-01T00:00:00Z`, `determinationAt`: `2027-05-10T00:00:00Z`, `settlementAt`: `2027-05-15T00:00:00Z`

## Section 5: Corrections & Rounding Rules (v1 Baseline)

- Corrections (Section 5.1): Official corrections published or made available prior to `settlementAt` supersede earlier reports (`latestUntilSettlement`).
- Rounding (Section 5.2): Observed values are rounded to `1` decimal place using round-half-up away from zero (`halfUp`).
- Safeguards: `missingData`, `metricDiscontinuation`, `definitionDrift`, `calendarChange`, `corporateAction` route to review (`meridian-panel-v1`); `latePublication: acceptUntilDetermination`, `sourceConflict: precedence`, `sourceReplacement: fallback`, `provisional: finalOnly`, `units: convertUSD`.

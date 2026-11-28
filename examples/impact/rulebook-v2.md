# Meridian Settlement Rulebook v2 (Synthetic Determination-Freeze Amendment)

This synthetic amended rulebook freezes corrections at determination and switches tie rounding to banker's half-even.

## Section 1: Contract Identity & Condition

- Identifier: `meridian-amendment-2027-q1` (`entityId: meridian`, `metricId: freight-volume`, `definitionId: freight-vol-v1`, `USD_million`)
- Period: `2027-Q1` (`2027-01-01T00:00:00Z` to `2027-04-01T00:00:00Z`, `meridian-fiscal`)
- Condition: settles YES when Freight Volume `> 100` USD_million, paying USD `1` (`0` for NO).
- Sources: priority 1 `primary-feed`; priority 2 `secondary-feed`; priority 3 `backup-feed` replacing `primary-feed`.

## Section 2: Clocks

- `observationStart`: `2027-01-01T00:00:00Z`, `observationEnd`: `2027-04-01T00:00:00Z`
- `publicationDeadline`: `2027-05-01T00:00:00Z`, `determinationAt`: `2027-05-10T00:00:00Z`, `settlementAt`: `2027-05-15T00:00:00Z`

## Section 5: Corrections & Rounding Rules (v2 Amended)

- Corrections (Section 5.1): Evidence and revisions freeze at `determinationAt`; later revisions do not affect settlement (`freezeAtDetermination`).
- Rounding (Section 5.2): Observed values are rounded to `1` decimal place using banker's half-even rounding (`halfEven`).
- Safeguards: `missingData`, `metricDiscontinuation`, `definitionDrift`, `calendarChange`, `corporateAction` route to review (`meridian-panel-v1`); `latePublication: acceptUntilDetermination`, `sourceConflict: precedence`, `sourceReplacement: fallback`, `provisional: finalOnly`, `units: convertUSD`.

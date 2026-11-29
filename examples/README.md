# ClaimLint Examples

All executable specifications in `examples/` are synthetic unless explicitly labeled as an incomplete real-contract research draft.

## Quick index

| Path                                                       | Type                  | Purpose                                                                                                                                                                                       |
| ---------------------------------------------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`broken-demo.json`](broken-demo.json)                     | Synthetic spec        | Schema-valid claim with omitted exception policies; `claimlint check` exits `1` with mature `UNDEFINED` counterexamples (e.g. `CL004 missing-publication`).                                   |
| [`hardened-demo.json`](hardened-demo.json)                 | Synthetic spec        | Explicit policies (`review`, `halfEven`, cutoff rules); `claimlint check` passes (`VERDICT: NO COUNTEREXAMPLE FOUND`). With `halfEven`, `31.04` bn rounds to `31.0` (`NO` vs `YES`).          |
| [`evidence/exact-strike.json`](evidence/exact-strike.json) | Synthetic evidence    | Single `31000 USD_million` observation tested against `hardened-demo.json` (`> 31 USD_billion` -> terminal `NO` after USD scaling and rounding).                                              |
| [`impact/`](impact/claim-v1.json)                          | Impact amendment pair | Baseline (`claim-v1.json`) vs. amended (`claim-v2.json`) rule specs with strict SHA-256 rulebook manifests (`provenance-v1.json`, `provenance-v2.json`, `rulebook-v1.md`, `rulebook-v2.md`).  |
| [`provenance/`](provenance/synthetic-claim.json)           | Provenance fixture    | Complete synthetic `ClaimSpecV1` + strict content-verified `ProvenanceManifestV1` citing `synthetic-rulebook.md`.                                                                             |
| [`real/`](real/README.md)                                  | Real-contract studies | Research boundary cases ([Kalshi / Zoom](real/zoom-fy2027-customers-100k.provenance.md), [ProphetX / Gemini](real/prophetx-gemini-nov2026-100m/provenance.md)); drafts remain `INVALID_SPEC`. |

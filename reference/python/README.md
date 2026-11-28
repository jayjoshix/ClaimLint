# ClaimLint Python Reference Implementation (`0.1.1` / Spec `1.0`)

Independent, zero-external-dependency Python reference implementation of ClaimLint V1 settlement semantics, built directly from the published Draft 2020-12 JSON Schemas (`schemas/v1/`), conformance corpus (`conformance/v1/`), and specification documentation (`docs/`).

## Purpose and Boundaries

This package exists **solely as an independent Python reference implementation for cross-language differential verification** against the frozen TypeScript V1 production implementation (built from the public V1 semantic contract and calibrated differentially against TypeScript). It is not a user-facing SDK, exchange, API server, or replacement CLI.

- **Supported Python:** `>= 3.11` (verified on Python `3.12.5`)
- **External dependencies:** None (Python standard library only: `decimal`, `hashlib`, `json`, `re`, `unittest`, integer calendar math)

## Running

From the repository root:

```sh
python reference/python/run_tests.py
python reference/python/run_conformance.py
```

Or run the JSON Lines cross-language protocol over stdin/stdout:

```sh
python reference/python/claimlint_ref/protocol.py
```

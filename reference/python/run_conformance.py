"""Run ClaimLint V1 conformance corpus independently with the Python reference resolver."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))

from claimlint_ref.canonical import (
    canonical_json,
    canonical_resolution_result,
    digest_claim_spec,
    digest_evaluation_context,
    digest_evidence_set,
    digest_resolution_result,
)
from claimlint_ref.resolver import resolve
from claimlint_ref.validation import validate_claim, validate_context, validate_evidence

DEFAULT_CORPUS_DIR = _HERE.parents[1] / "conformance" / "v1"


def _load_json(path: Path) -> Any:
    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


def run_conformance(corpus_dir: Path = DEFAULT_CORPUS_DIR) -> tuple[int, int, list[dict[str, Any]]]:
    manifest = _load_json(corpus_dir / "manifest.json")
    cases = sorted(manifest["cases"], key=lambda entry: entry["id"])
    results: list[dict[str, Any]] = []

    for entry in cases:
        case_dir = corpus_dir / entry["path"]
        claim = _load_json(case_dir / "claim.json")
        evidence = _load_json(case_dir / "evidence.json")
        context = _load_json(case_dir / "context.json")
        expected = _load_json(case_dir / "expected.json")

        failures: list[str] = []
        claim_val = validate_claim(claim)
        ev_val = validate_evidence(evidence)
        ctx_val = validate_context(context)

        exp_val = expected["validation"]
        if claim_val["schemaValid"] != exp_val["claimSchemaValid"]:
            failures.append(
                f"claimSchemaValid: expected {exp_val['claimSchemaValid']}, got {claim_val['schemaValid']}"
            )
        if claim_val["valid"] != exp_val["claimValid"]:
            failures.append(
                f"claimValid: expected {exp_val['claimValid']}, got {claim_val['valid']}"
            )
        if "expectedIssueCodes" in exp_val:
            actual_codes = sorted({i["code"] for i in claim_val["issues"]})
            expected_codes = sorted(set(exp_val["expectedIssueCodes"]))
            if actual_codes != expected_codes:
                failures.append(
                    f"expectedIssueCodes: expected {expected_codes}, got {actual_codes}"
                )
        if ev_val["valid"] != exp_val["evidenceSchemaValid"]:
            failures.append(
                f"evidenceSchemaValid: expected {exp_val['evidenceSchemaValid']}, got {ev_val['valid']}"
            )
        if ctx_val["valid"] != exp_val["contextSchemaValid"]:
            failures.append(
                f"contextSchemaValid: expected {exp_val['contextSchemaValid']}, got {ctx_val['valid']}"
            )

        actual_claim_digest = digest_claim_spec(claim) if claim_val["valid"] else None
        if actual_claim_digest != expected["digests"]["claimSpec"]:
            failures.append(
                f"digests.claimSpec: expected {expected['digests']['claimSpec']}, got {actual_claim_digest}"
            )
        actual_ev_digest = digest_evidence_set(evidence) if ev_val["valid"] else None
        if actual_ev_digest != expected["digests"]["evidenceSet"]:
            failures.append(
                f"digests.evidenceSet: expected {expected['digests']['evidenceSet']}, got {actual_ev_digest}"
            )
        actual_ctx_digest = digest_evaluation_context(context) if ctx_val["valid"] else None
        if actual_ctx_digest != expected["digests"]["evaluationContext"]:
            failures.append(
                f"digests.evaluationContext: expected {expected['digests']['evaluationContext']}, got {actual_ctx_digest}"
            )

        actual = resolve(claim, evidence, context)
        actual_semantic = canonical_resolution_result(actual)
        expected_semantic = canonical_resolution_result(expected["resolution"])
        if canonical_json(actual_semantic) != canonical_json(expected_semantic):
            failures.append(
                f"semanticResolution mismatch: expected {canonical_json(expected_semantic)}, got {canonical_json(actual_semantic)}"
            )
        actual_sem_digest = digest_resolution_result(actual)
        if actual_sem_digest != expected["digests"]["semanticResolution"]:
            failures.append(
                f"digests.semanticResolution: expected {expected['digests']['semanticResolution']}, got {actual_sem_digest}"
            )

        results.append(
            {
                "id": entry["id"],
                "passed": len(failures) == 0,
                "failures": failures,
            }
        )

    passed = sum(1 for r in results if r["passed"])
    failed = len(results) - passed
    return passed, failed, results


def main() -> int:
    passed, failed, results = run_conformance()
    print("ClaimLint Python reference conformance v1\n")
    for item in results:
        status = "PASS" if item["passed"] else "FAIL"
        print(f"{status} {item['id']}")
        for msg in item["failures"]:
            print(f"  {msg}")
    print(f"\n{passed} passed\n{failed} failed")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())

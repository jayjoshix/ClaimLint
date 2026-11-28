"""Deterministic single-line JSONL cross-language reference protocol."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from claimlint_ref.canonical import (
    canonical_resolution_result,
    digest_claim_spec,
    digest_evaluation_context,
    digest_evidence_set,
    digest_resolution_result,
)
from claimlint_ref.resolver import ENGINE_VERSION, _resolve_validated, _result
from claimlint_ref.validation import validate_claim, validate_context, validate_evidence


def handle_request(payload: dict[str, Any]) -> dict[str, Any]:
    """Process one JSON request (`spec`, `evidence`, `context`) and return resolution + digests."""
    if not isinstance(payload, dict):
        raise ValueError("Protocol request must be a JSON object")
    if "spec" not in payload or "evidence" not in payload or "context" not in payload:
        raise ValueError("Protocol request must contain 'spec', 'evidence', and 'context'")

    spec = payload["spec"]
    evidence = payload["evidence"]
    context = payload["context"]

    claim_val = validate_claim(spec)
    ev_val = validate_evidence(evidence)
    ctx_val = validate_context(context)
    if not claim_val["valid"]:
        resolution = _result("INVALID_SPEC", "SPEC_INVALID")
    elif not ev_val["valid"]:
        resolution = _result("UNDEFINED", "INVALID_EVIDENCE")
    elif not ctx_val["valid"]:
        resolution = _result("UNDEFINED", "INVALID_CONTEXT")
    else:
        resolution = _resolve_validated(spec, evidence, context)
    semantic = canonical_resolution_result(resolution)

    claim_digest = digest_claim_spec(spec) if claim_val["valid"] else None
    ev_digest = digest_evidence_set(evidence) if ev_val["valid"] else None
    ctx_digest = digest_evaluation_context(context) if ctx_val["valid"] else None
    sem_digest = digest_resolution_result(resolution)

    return {
        "engineVersion": ENGINE_VERSION,
        "validation": {
            "claimSchemaValid": claim_val["schemaValid"],
            "claimValid": claim_val["valid"],
            "issueCodes": sorted({issue["code"] for issue in claim_val["issues"]}),
            "evidenceSchemaValid": ev_val["valid"],
            "contextSchemaValid": ctx_val["valid"],
        },
        "resolution": resolution,
        "semantic": semantic,
        "digests": {
            "claimSpec": claim_digest,
            "evidenceSet": ev_digest,
            "evaluationContext": ctx_digest,
            "semanticResolution": sem_digest,
        },
    }


def main() -> int:
    """Serve deterministic JSON Lines requests on stdin -> stdout."""
    for line_no, raw_line in enumerate(sys.stdin, start=1):
        stripped = raw_line.strip()
        if not stripped:
            continue
        try:
            payload = json.loads(stripped)
            response = handle_request(payload)
            sys.stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
            sys.stdout.flush()
        except Exception as exc:
            sys.stderr.write(f"Protocol error on line {line_no}: {exc}\n")
            sys.stderr.flush()
            return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

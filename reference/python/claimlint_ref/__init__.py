"""Independent Python reference implementation of ClaimLint v1.0 semantics."""

from .canonical import (
    canonical_claim_spec,
    canonical_evaluation_context,
    canonical_evidence_set,
    canonical_json,
    canonical_resolution_result,
    digest_claim_spec,
    digest_evaluation_context,
    digest_evidence_set,
    digest_resolution_result,
    sha256_hex,
)
from .resolver import resolve
from .validation import validate_claim, validate_context, validate_evidence

__all__ = [
    "canonical_claim_spec",
    "canonical_evaluation_context",
    "canonical_evidence_set",
    "canonical_json",
    "canonical_resolution_result",
    "digest_claim_spec",
    "digest_evaluation_context",
    "digest_evidence_set",
    "digest_resolution_result",
    "resolve",
    "sha256_hex",
    "validate_claim",
    "validate_context",
    "validate_evidence",
]

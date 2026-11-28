"""Independent canonical JSON and SHA-256 semantic identity computation."""

from __future__ import annotations

import hashlib
import json
import math
from copy import deepcopy
from typing import Any

from .time_semantics import normalize_instant
from .validation import validate_claim, validate_context, validate_evidence


def utf16_key(text: str) -> bytes:
    """UTF-16BE sort key matching JavaScript UTF-16 code-unit lexicographic comparison."""
    return text.encode("utf-16-be")


def _canonicalize_value(value: Any) -> str:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError(f"Non-finite float cannot be canonicalized: {value!r}")
        if value == 0.0:
            return "0"
        return json.dumps(value, allow_nan=False)
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, list):
        return "[" + ",".join(_canonicalize_value(item) for item in value) + "]"
    if isinstance(value, dict):
        items = sorted(value.items(), key=lambda kv: utf16_key(str(kv[0])))
        parts = [
            f"{json.dumps(k, ensure_ascii=False)}:{_canonicalize_value(v)}"
            for k, v in items
        ]
        return "{" + ",".join(parts) + "}"
    raise TypeError(f"Unsupported type for canonical JSON: {type(value).__name__}")


def canonical_json(value: Any) -> str:
    """Deterministic key-sorted, whitespace-free UTF-8 JSON representation."""
    return _canonicalize_value(value)


def sha256_hex(text: str) -> str:
    """Lowercase 64-char hex SHA-256 over UTF-8 bytes of `text`."""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def canonical_claim_spec(raw: Any) -> dict[str, Any]:
    """Validate and normalize a ClaimSpecV1 object for canonical identity."""
    validation = validate_claim(raw)
    if not validation["valid"]:
        issues = "; ".join(i["message"] for i in validation["issues"])
        raise ValueError(f"Invalid ClaimSpecV1: {issues}")
    spec = deepcopy(raw)
    spec["reference"]["reportingPeriod"]["start"] = normalize_instant(
        spec["reference"]["reportingPeriod"]["start"]
    )
    spec["reference"]["reportingPeriod"]["end"] = normalize_instant(
        spec["reference"]["reportingPeriod"]["end"]
    )
    for field in (
        "observationStart",
        "observationEnd",
        "publicationDeadline",
        "determinationAt",
        "settlementAt",
    ):
        spec["timing"][field] = normalize_instant(spec["timing"][field])
    if "provenance" in spec and "retrievedAt" in spec["provenance"]:
        spec["provenance"]["retrievedAt"] = normalize_instant(
            spec["provenance"]["retrievedAt"]
        )
    spec["sources"] = sorted(
        spec["sources"],
        key=lambda src: (src["priority"], utf16_key(src["id"])),
    )
    return spec


def digest_claim_spec(raw: Any) -> str:
    """Compute SHA-256 contract digest of a valid ClaimSpecV1."""
    return sha256_hex(canonical_json(canonical_claim_spec(raw)))


def _normalize_observation_for_identity(raw_obs: dict[str, Any]) -> dict[str, Any]:
    obs = deepcopy(raw_obs)
    obs["reportingPeriod"]["start"] = normalize_instant(obs["reportingPeriod"]["start"])
    obs["reportingPeriod"]["end"] = normalize_instant(obs["reportingPeriod"]["end"])
    obs["publishedAt"] = normalize_instant(obs["publishedAt"])
    obs["availableAt"] = normalize_instant(obs["availableAt"])
    return obs


def _normalize_event_for_identity(raw_evt: dict[str, Any]) -> dict[str, Any]:
    evt = deepcopy(raw_evt)
    evt["occurredAt"] = normalize_instant(evt["occurredAt"])
    evt["availableAt"] = normalize_instant(evt["availableAt"])
    return evt


def _dedupe_and_sort_items(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    by_json: dict[str, dict[str, Any]] = {}
    for item in items:
        encoded = canonical_json(item)
        if encoded not in by_json:
            by_json[encoded] = item
    return sorted(
        by_json.values(),
        key=lambda item: (utf16_key(item["id"]), utf16_key(canonical_json(item))),
    )


def canonical_evidence_set(raw: Any) -> dict[str, Any]:
    """Validate and normalize an EvidenceSet for canonical content identity."""
    check = validate_evidence(raw)
    if not check["valid"]:
        raise ValueError(f"Invalid EvidenceSet: {'; '.join(check['errors'])}")
    observations = _dedupe_and_sort_items(
        [_normalize_observation_for_identity(obs) for obs in raw["observations"]]
    )
    events = _dedupe_and_sort_items(
        [_normalize_event_for_identity(evt) for evt in raw.get("events", [])]
    )
    return {"observations": observations, "events": events}


def digest_evidence_set(raw: Any) -> str:
    """Compute SHA-256 digest of a schema-valid EvidenceSet."""
    return sha256_hex(canonical_json(canonical_evidence_set(raw)))


def canonical_evaluation_context(raw: Any) -> dict[str, Any]:
    """Validate and normalize an EvaluationContext for canonical identity."""
    check = validate_context(raw)
    if not check["valid"]:
        raise ValueError(f"Invalid EvaluationContext: {'; '.join(check['errors'])}")
    ctx: dict[str, Any] = {"asOf": normalize_instant(raw["asOf"])}
    if "settlementAttemptAt" in raw:
        ctx["settlementAttemptAt"] = normalize_instant(raw["settlementAttemptAt"])
    return ctx


def digest_evaluation_context(raw: Any) -> str:
    """Compute SHA-256 digest of a schema-valid EvaluationContext."""
    return sha256_hex(canonical_json(canonical_evaluation_context(raw)))


def canonical_resolution_result(result: dict[str, Any]) -> dict[str, Any]:
    """Project ResolutionResult onto its normative cross-language semantic fields."""
    out: dict[str, Any] = {
        "status": result["status"],
        "terminal": result["terminal"],
        "reasonCodes": list(result["reasonCodes"]),
        "evidenceUsed": sorted(set(result["evidenceUsed"]), key=utf16_key),
    }
    if "payout" in result and result["payout"] is not None:
        out["payout"] = {
            "currency": result["payout"]["currency"],
            "amount": result["payout"]["amount"],
        }
    if "reviewProcessId" in result and result["reviewProcessId"] is not None:
        out["reviewProcessId"] = result["reviewProcessId"]
    return out


def digest_resolution_result(result: dict[str, Any]) -> str:
    """Compute SHA-256 digest over normative semantic ResolutionResult fields."""
    return sha256_hex(canonical_json(canonical_resolution_result(result)))

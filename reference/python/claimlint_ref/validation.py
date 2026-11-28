"""Independent Draft 2020-12 JSON Schema subset & ClaimLint v1.0 domain validation."""

from __future__ import annotations

import json
import math
import re
from functools import lru_cache
from pathlib import Path
from typing import Any

from .decimal_semantics import compare_decimal, USD_UNIT_POWERS
from .time_semantics import compare_time, is_schema_valid_instant

_SCHEMAS_DIR = Path(__file__).resolve().parents[3] / "schemas" / "v1"


class UnsupportedSchemaKeywordError(ValueError):
    """Raised when a JSON Schema uses keywords or types outside ClaimLint's supported V1 Draft 2020-12 subset."""


SUPPORTED_SCHEMA_KEYWORDS = frozenset(
    {
        "$id",
        "$schema",
        "additionalProperties",
        "anyOf",
        "const",
        "description",
        "enum",
        "items",
        "maxItems",
        "maxLength",
        "maximum",
        "minItems",
        "minLength",
        "minimum",
        "not",
        "pattern",
        "properties",
        "propertyNames",
        "required",
        "title",
        "type",
    }
)

SUPPORTED_SCHEMA_TYPES = frozenset(
    {"string", "integer", "number", "boolean", "array", "object"}
)


def assert_supported_schema(schema: Any, path: str = "$schema") -> None:
    """Fail closed if a JSON Schema node uses any keyword or type outside ClaimLint's V1 subset."""
    if not isinstance(schema, dict):
        raise UnsupportedSchemaKeywordError(
            f"Unsupported non-object JSON Schema at {path}: {type(schema).__name__}"
        )
    unsupported = set(schema.keys()) - SUPPORTED_SCHEMA_KEYWORDS
    if unsupported:
        raise UnsupportedSchemaKeywordError(
            f"Unsupported JSON Schema keyword(s) at {path}: {', '.join(sorted(unsupported))}"
        )
    if "type" in schema:
        expected_type = schema["type"]
        if not isinstance(expected_type, str) or expected_type not in SUPPORTED_SCHEMA_TYPES:
            raise UnsupportedSchemaKeywordError(
                f"Unsupported JSON Schema type at {path}.type: {expected_type!r}"
            )
    if "not" in schema:
        assert_supported_schema(schema["not"], f"{path}.not")
    if "anyOf" in schema:
        any_of = schema["anyOf"]
        if not isinstance(any_of, list):
            raise UnsupportedSchemaKeywordError(
                f"Unsupported JSON Schema anyOf at {path}.anyOf: expected array"
            )
        for idx, sub in enumerate(any_of):
            assert_supported_schema(sub, f"{path}.anyOf[{idx}]")
    if "items" in schema:
        assert_supported_schema(schema["items"], f"{path}.items")
    if "propertyNames" in schema:
        assert_supported_schema(schema["propertyNames"], f"{path}.propertyNames")
    if "properties" in schema:
        props = schema["properties"]
        if not isinstance(props, dict):
            raise UnsupportedSchemaKeywordError(
                f"Unsupported JSON Schema properties at {path}.properties: expected object"
            )
        for key, sub in props.items():
            assert_supported_schema(sub, f"{path}.properties.{key}")
    if "additionalProperties" in schema:
        addl = schema["additionalProperties"]
        if not isinstance(addl, (bool, dict)):
            raise UnsupportedSchemaKeywordError(
                f"Unsupported JSON Schema additionalProperties at {path}.additionalProperties"
            )
        if isinstance(addl, dict):
            assert_supported_schema(addl, f"{path}.additionalProperties")

_REVIEW_POLICY_KEYS = (
    "missingData",
    "latePublication",
    "sourceConflict",
    "corrections",
    "sourceReplacement",
    "metricDiscontinuation",
    "definitionDrift",
    "calendarChange",
    "corporateAction",
    "provisional",
)

_INSTANT_SCHEMA_DESCRIPTIONS = {
    "ISO-8601 instant string with explicit UTC offset; full calendar validity and leap-second (:60) rejection are enforced at runtime.",
}
_INSTANT_SCHEMA_PATTERN = r"(?:Z|[+-]\d{2}:\d{2})$"


@lru_cache(maxsize=16)
def load_public_schema(filename: str) -> dict[str, Any]:
    """Load one checked-in public Draft 2020-12 JSON schema subset from `schemas/v1/`."""
    path = _SCHEMAS_DIR / filename
    with path.open("r", encoding="utf-8") as handle:
        schema = json.load(handle)
    assert_supported_schema(schema, f"schemas/v1/{filename}")
    return schema


@lru_cache(maxsize=64)
def _compile_ecma_pattern(pattern: str) -> re.Pattern[str]:
    """Compile JSON Schema regex cleanly with ASCII digits and literal end-of-string."""
    transformed = pattern
    if transformed.startswith("^"):
        transformed = r"\A" + transformed[1:]
    if transformed.endswith("$") and not transformed.endswith(r"\$"):
        transformed = transformed[:-1] + r"\Z"
    return re.compile(transformed, re.ASCII)


def _is_json_integer(value: Any) -> bool:
    if isinstance(value, bool):
        return False
    if isinstance(value, int):
        return True
    if isinstance(value, float):
        return math.isfinite(value) and value.is_integer()
    return False


def _is_json_number(value: Any) -> bool:
    if isinstance(value, bool):
        return False
    if isinstance(value, (int, float)):
        return math.isfinite(float(value))
    return False


def validate_against_schema(
    value: Any,
    schema: dict[str, Any],
    path: str = "$",
    _schema_checked: bool = False,
) -> list[tuple[str, str]]:
    """Validate `value` against ClaimLint's supported Draft 2020-12 JSON Schema subset and instant rules."""
    if not _schema_checked:
        assert_supported_schema(schema, "$schema")

    errors: list[tuple[str, str]] = []
    if len(schema) == 0:
        return errors

    if "const" in schema:
        expected = schema["const"]
        if type(value) is not type(expected) and not (
            _is_json_number(value) and _is_json_number(expected)
        ):
            errors.append((path, f"Expected const {expected!r}"))
            return errors
        if value != expected:
            errors.append((path, f"Expected const {expected!r}"))

    if "enum" in schema:
        matched_enum = any(
            (type(value) is type(item) or (_is_json_number(value) and _is_json_number(item)))
            and value == item
            for item in schema["enum"]
        )
        if not matched_enum:
            errors.append((path, f"Expected one of {schema['enum']!r}"))

    if "not" in schema:
        if len(validate_against_schema(value, schema["not"], path, _schema_checked=True)) == 0:
            errors.append((path, "Value matched forbidden 'not' subschema"))

    if "anyOf" in schema:
        if not any(
            len(validate_against_schema(value, sub, path, _schema_checked=True)) == 0
            for sub in schema["anyOf"]
        ):
            errors.append((path, "Value matched none of 'anyOf' branches"))

    expected_type = schema.get("type")
    if expected_type == "string":
        if not isinstance(value, str):
            errors.append((path, "Expected string"))
            return errors
        if "minLength" in schema and len(value) < schema["minLength"]:
            errors.append((path, f"String shorter than {schema['minLength']}"))
        if "maxLength" in schema and len(value) > schema["maxLength"]:
            errors.append((path, f"String longer than {schema['maxLength']}"))
        if "pattern" in schema:
            if _compile_ecma_pattern(schema["pattern"]).search(value) is None:
                errors.append((path, f"String failed pattern {schema['pattern']}"))
        if (
            schema.get("description") in _INSTANT_SCHEMA_DESCRIPTIONS
            or schema.get("pattern") == _INSTANT_SCHEMA_PATTERN
        ):
            if not is_schema_valid_instant(value):
                errors.append((path, "Invalid explicit-offset ISO-8601 instant"))
    elif expected_type == "integer":
        if not _is_json_integer(value):
            errors.append((path, "Expected integer"))
            return errors
        num = int(value)
        if "minimum" in schema and num < schema["minimum"]:
            errors.append((path, f"Integer below minimum {schema['minimum']}"))
        if "maximum" in schema and num > schema["maximum"]:
            errors.append((path, f"Integer above maximum {schema['maximum']}"))
    elif expected_type == "number":
        if not _is_json_number(value):
            errors.append((path, "Expected finite number"))
            return errors
        if "minimum" in schema and float(value) < schema["minimum"]:
            errors.append((path, f"Number below minimum {schema['minimum']}"))
        if "maximum" in schema and float(value) > schema["maximum"]:
            errors.append((path, f"Number above maximum {schema['maximum']}"))
    elif expected_type == "boolean":
        if not isinstance(value, bool):
            errors.append((path, "Expected boolean"))
    elif expected_type == "array":
        if not isinstance(value, list):
            errors.append((path, "Expected array"))
            return errors
        if "minItems" in schema and len(value) < schema["minItems"]:
            errors.append((path, f"Array fewer than {schema['minItems']} items"))
        if "maxItems" in schema and len(value) > schema["maxItems"]:
            errors.append((path, f"Array exceeds {schema['maxItems']} items"))
        item_schema = schema.get("items")
        if isinstance(item_schema, dict):
            for idx, item in enumerate(value):
                errors.extend(
                    validate_against_schema(
                        item, item_schema, f"{path}[{idx}]", _schema_checked=True
                    )
                )
    elif expected_type == "object":
        if not isinstance(value, dict):
            errors.append((path, "Expected object"))
            return errors
        props: dict[str, Any] = schema.get("properties", {})
        for req in schema.get("required", []):
            if req not in value:
                errors.append((f"{path}.{req}", f"Missing required field '{req}'"))
        prop_names = schema.get("propertyNames")
        if isinstance(prop_names, dict):
            for key in value:
                errors.extend(
                    validate_against_schema(
                        key, prop_names, f"{path}<key:{key}>", _schema_checked=True
                    )
                )
        addl = schema.get("additionalProperties", True)
        for key, val in value.items():
            if not isinstance(key, str):
                errors.append((path, "Object key must be string"))
                continue
            subpath = f"{path}.{key}" if path != "$" else key
            if key in props:
                errors.extend(
                    validate_against_schema(
                        val, props[key], subpath, _schema_checked=True
                    )
                )
            elif addl is False:
                errors.append((subpath, f"Unrecognized property '{key}'"))
            elif isinstance(addl, dict):
                errors.extend(
                    validate_against_schema(
                        val, addl, subpath, _schema_checked=True
                    )
                )

    return errors


def validate_evidence(raw: Any) -> dict[str, Any]:
    """Validate an EvidenceSet against `evidence-set.schema.json` + instant bounds."""
    schema = load_public_schema("evidence-set.schema.json")
    raw_errors = validate_against_schema(raw, schema, "$")
    return {
        "valid": len(raw_errors) == 0,
        "errors": [f"{p}: {m}" for p, m in raw_errors],
    }


def validate_context(raw: Any) -> dict[str, Any]:
    """Validate an EvaluationContext against `evaluation-context.schema.json` + instant bounds."""
    schema = load_public_schema("evaluation-context.schema.json")
    raw_errors = validate_against_schema(raw, schema, "$")
    return {
        "valid": len(raw_errors) == 0,
        "errors": [f"{p}: {m}" for p, m in raw_errors],
    }


def validate_claim_schema(raw: Any) -> list[tuple[str, str]]:
    """Run Draft 2020-12 schema and runtime instant validation on a ClaimSpecV1."""
    schema = load_public_schema("claim-spec.schema.json")
    return validate_against_schema(raw, schema, "$")


def validate_claim(raw: Any) -> dict[str, Any]:
    """Validate schema and all documented ClaimSpecV1 cross-field domain invariants."""
    schema_errors = validate_claim_schema(raw)
    if schema_errors:
        return {
            "schemaValid": False,
            "valid": False,
            "issues": [
                {
                    "code": "CL001",
                    "path": "" if p == "$" else p,
                    "message": msg,
                }
                for p, msg in schema_errors
            ],
        }

    spec: dict[str, Any] = raw
    issues: list[dict[str, str]] = []

    def add(code: str, path: str, message: str) -> None:
        issues.append({"code": code, "path": path, "message": message})

    # 1. Binary payout domain bounds [0, 1] and distinctness (CL001)
    payout = spec["payout"]
    yes_amt = payout["yes"]
    no_amt = payout["no"]
    if compare_decimal(yes_amt, "0") < 0 or compare_decimal(yes_amt, "1") > 0:
        add("CL001", "payout.yes", "Payout 'yes' must lie within USD [0, 1]")
    if compare_decimal(no_amt, "0") < 0 or compare_decimal(no_amt, "1") > 0:
        add("CL001", "payout.no", "Payout 'no' must lie within USD [0, 1]")
    if compare_decimal(yes_amt, no_amt) == 0:
        add("CL001", "payout", "Payouts for 'yes' and 'no' must be distinct")

    # 2. Normalized-public provenance completeness (CL001)
    provenance = spec.get("provenance")
    if isinstance(provenance, dict) and provenance.get("kind") == "normalized-public":
        if not provenance.get("retrievedAt"):
            add(
                "CL001",
                "provenance.retrievedAt",
                "normalized-public provenance requires retrievedAt",
            )
        if not provenance.get("reference"):
            add(
                "CL001",
                "provenance.reference",
                "normalized-public provenance requires reference",
            )

    # 3. Source identity, priority uniqueness, and replacement parent uniqueness/existence (CL002)
    sources: list[dict[str, Any]] = spec["sources"]
    seen_ids: set[str] = set()
    seen_priorities: set[int] = set()
    replaces_targets: set[str] = set()

    for idx, src in enumerate(sources):
        sid = src["id"]
        prio = src["priority"]
        if sid in seen_ids:
            add("CL002", f"sources[{idx}].id", f"Duplicate source ID: {sid}")
        seen_ids.add(sid)
        if prio in seen_priorities:
            add(
                "CL002",
                f"sources[{idx}].priority",
                f"Duplicate source priority: {prio}",
            )
        seen_priorities.add(prio)

    by_id = {src["id"]: src for src in sources}
    for idx, src in enumerate(sources):
        parent = src.get("replaces")
        if parent is not None:
            if parent not in by_id:
                add(
                    "CL002",
                    f"sources[{idx}].replaces",
                    f"Unknown replacement parent '{parent}'",
                )
            elif parent in replaces_targets:
                add(
                    "CL002",
                    f"sources[{idx}].replaces",
                    f"Multiple replacements declared for parent '{parent}'",
                )
            replaces_targets.add(parent)

    # 4. Replacement graph acyclicity (CL003)
    for src in sources:
        visited: set[str] = set()
        curr: str | None = src["id"]
        while curr is not None and curr in by_id:
            if curr in visited:
                add("CL003", "sources", "Cyclic source replacement graph")
                break
            visited.add(curr)
            curr = by_id[curr].get("replaces")
        else:
            continue
        break

    # 5. Timing order and reportingPeriod alignment (CL003)
    timing = spec["timing"]
    if compare_time(timing["observationStart"], timing["observationEnd"]) >= 0:
        add(
            "CL003",
            "timing",
            "timing.observationStart must strictly precede timing.observationEnd",
        )
    if compare_time(timing["observationEnd"], timing["publicationDeadline"]) > 0:
        add(
            "CL003",
            "timing",
            "timing.observationEnd must not exceed timing.publicationDeadline",
        )
    if compare_time(timing["publicationDeadline"], timing["determinationAt"]) > 0:
        add(
            "CL003",
            "timing",
            "timing.publicationDeadline must not exceed timing.determinationAt",
        )
    if compare_time(timing["determinationAt"], timing["settlementAt"]) > 0:
        add(
            "CL003",
            "timing",
            "timing.determinationAt must not exceed timing.settlementAt",
        )

    period = spec["reference"]["reportingPeriod"]
    if compare_time(period["start"], timing["observationStart"]) != 0:
        add(
            "CL003",
            "reference.reportingPeriod.start",
            "reportingPeriod.start must equal timing.observationStart",
        )
    if compare_time(period["end"], timing["observationEnd"]) != 0:
        add(
            "CL003",
            "reference.reportingPeriod.end",
            "reportingPeriod.end must equal timing.observationEnd",
        )

    # 6. Policy relationships: dispute required for 'review'; convertUSD requires USD unit (CL003)
    policies = spec["policies"]
    uses_review = any(policies.get(k) == "review" for k in _REVIEW_POLICY_KEYS)
    if uses_review and "dispute" not in policies:
        add(
            "CL003",
            "policies.dispute",
            "policies.dispute is required whenever any policy routes to 'review'",
        )
    if policies.get("units") == "convertUSD" and spec["reference"]["unit"] not in USD_UNIT_POWERS:
        add(
            "CL003",
            "policies.units",
            "policies.units='convertUSD' is only valid when reference.unit is a USD unit",
        )

    return {
        "schemaValid": True,
        "valid": len(issues) == 0,
        "issues": issues,
    }

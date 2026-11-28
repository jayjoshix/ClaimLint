"""Unit tests for independent JSON Schema & semantic cross-field validation."""

from __future__ import annotations

import json
import unittest
from copy import deepcopy
from pathlib import Path

from claimlint_ref.validation import validate_claim, validate_context, validate_evidence

REPO_ROOT = Path(__file__).resolve().parents[3]


def base_claim() -> dict:
    return json.loads(
        (REPO_ROOT / "examples/hardened-demo.json").read_text(encoding="utf-8")
    )


class ValidationTests(unittest.TestCase):
    def test_valid_demos_pass(self) -> None:
        for rel in ("examples/hardened-demo.json", "examples/broken-demo.json"):
            spec = json.loads((REPO_ROOT / rel).read_text(encoding="utf-8"))
            res = validate_claim(spec)
            self.assertTrue(res["schemaValid"], res)
            self.assertTrue(res["valid"], res)

    def test_source_identity_priority_and_cycles(self) -> None:
        spec = base_claim()
        spec["sources"].append({"id": "issuer", "name": "Dup", "priority": 4})
        res = validate_claim(spec)
        self.assertFalse(res["valid"])
        self.assertIn("CL002", [i["code"] for i in res["issues"]])

        spec = base_claim()
        spec["sources"][1]["priority"] = 1
        res = validate_claim(spec)
        self.assertIn("CL002", [i["code"] for i in res["issues"]])

        spec = base_claim()
        spec["sources"][2]["replaces"] = "nonexistent"
        res = validate_claim(spec)
        self.assertIn("CL002", [i["code"] for i in res["issues"]])

        spec = base_claim()
        spec["sources"].append({"id": "arch2", "name": "Dup rep", "priority": 4, "replaces": "issuer"})
        res = validate_claim(spec)
        self.assertIn("CL002", [i["code"] for i in res["issues"]])

        # Cyclic replacement -> CL003
        spec = base_claim()
        spec["sources"][0]["replaces"] = "archive"
        res = validate_claim(spec)
        self.assertTrue(res["schemaValid"])
        self.assertIn("CL003", [i["code"] for i in res["issues"]])

    def test_timing_and_period_bounds(self) -> None:
        spec = base_claim()
        spec["timing"]["observationEnd"] = spec["timing"]["observationStart"]
        res = validate_claim(spec)
        self.assertIn("CL003", [i["code"] for i in res["issues"]])

        spec = base_claim()
        spec["timing"]["determinationAt"] = "2027-02-05T00:00:00Z"
        res = validate_claim(spec)
        self.assertIn("CL003", [i["code"] for i in res["issues"]])

        spec = base_claim()
        spec["reference"]["reportingPeriod"]["start"] = "2026-10-02T00:00:00Z"
        res = validate_claim(spec)
        self.assertIn("CL003", [i["code"] for i in res["issues"]])

    def test_payout_and_policy_relationships(self) -> None:
        spec = base_claim()
        spec["payout"]["yes"] = "0"
        res = validate_claim(spec)
        self.assertIn("CL001", [i["code"] for i in res["issues"]])

        spec = base_claim()
        spec["payout"]["yes"] = "1.01"
        res = validate_claim(spec)
        self.assertIn("CL001", [i["code"] for i in res["issues"]])

        spec = base_claim()
        del spec["policies"]["dispute"]
        res = validate_claim(spec)
        self.assertIn("CL003", [i["code"] for i in res["issues"]])

        spec = base_claim()
        spec["reference"]["unit"] = "percent"
        res = validate_claim(spec)
        self.assertIn("CL003", [i["code"] for i in res["issues"]])

    def test_schema_types_and_ecma_regex_guarantees(self) -> None:
        spec = base_claim()
        # Boolean must never be accepted for integer priority/decimalPlaces
        bad_bool = deepcopy(spec)
        bad_bool["sources"][0]["priority"] = True
        self.assertFalse(validate_claim(bad_bool)["schemaValid"])

        # Trailing newline in anchored pattern must be rejected
        bad_newline = deepcopy(spec)
        bad_newline["id"] = "valid-id\n"
        self.assertFalse(validate_claim(bad_newline)["schemaValid"])

        # Arabic-Indic digit must be rejected in pattern
        bad_unicode_digit = deepcopy(spec)
        bad_unicode_digit["condition"]["strike"] = "\u0663\u0661"
        self.assertFalse(validate_claim(bad_unicode_digit)["schemaValid"])

        # Invalid evidence / context
        self.assertFalse(validate_evidence({})["valid"])
        self.assertFalse(validate_context({"asOf": "2027-02-29T00:00:00Z"})["valid"])


class SchemaSubsetFailClosedTests(unittest.TestCase):
    def test_all_v1_public_schemas_use_only_supported_subset(self) -> None:
        from pathlib import Path
        import json
        from claimlint_ref.validation import (
            SUPPORTED_SCHEMA_KEYWORDS,
            SUPPORTED_SCHEMA_TYPES,
            assert_supported_schema,
            load_public_schema,
        )

        schemas_dir = Path(__file__).resolve().parents[3] / "schemas" / "v1"
        schema_files = sorted(p.name for p in schemas_dir.glob("*.schema.json"))
        self.assertGreaterEqual(len(schema_files), 1)

        def walk_schema(node: object, loc: str) -> None:
            if not isinstance(node, dict):
                return
            self.assertTrue(
                set(node.keys()).issubset(SUPPORTED_SCHEMA_KEYWORDS),
                f"{loc} has unsupported keywords: {set(node.keys()) - SUPPORTED_SCHEMA_KEYWORDS}",
            )
            if "type" in node:
                self.assertIn(node["type"], SUPPORTED_SCHEMA_TYPES, loc)
            if "not" in node:
                walk_schema(node["not"], f"{loc}.not")
            if "anyOf" in node:
                for i, sub in enumerate(node["anyOf"]):
                    walk_schema(sub, f"{loc}.anyOf[{i}]")
            if "items" in node:
                walk_schema(node["items"], f"{loc}.items")
            if "propertyNames" in node:
                walk_schema(node["propertyNames"], f"{loc}.propertyNames")
            for k, sub in node.get("properties", {}).items():
                walk_schema(sub, f"{loc}.properties.{k}")
            if isinstance(node.get("additionalProperties"), dict):
                walk_schema(node["additionalProperties"], f"{loc}.additionalProperties")

        for filename in schema_files:
            loaded = load_public_schema(filename)
            raw = json.loads((schemas_dir / filename).read_text(encoding="utf-8"))
            self.assertEqual(loaded, raw)
            assert_supported_schema(loaded, filename)
            walk_schema(loaded, filename)

    def test_fail_closed_on_unsupported_keywords_and_types(self) -> None:
        from claimlint_ref.validation import (
            UnsupportedSchemaKeywordError,
            assert_supported_schema,
            validate_against_schema,
        )

        unsupported_schemas = [
            ({"type": "object", "allOf": [{"required": ["a"]}]}, {}),
            ({"type": "object", "oneOf": [{"required": ["a"]}]}, {}),
            ({"$ref": "#/$defs/foo"}, {}),
            ({"type": "integer", "exclusiveMinimum": 0}, 1),
            ({"type": "array", "uniqueItems": True, "items": {"type": "string"}}, ["a"]),
            ({"type": "string", "format": "date-time"}, "2027-01-01T00:00:00Z"),
            (
                {
                    "type": "object",
                    "properties": {"x": {"type": "number", "multipleOf": 0.5}},
                },
                {},  # Must fail closed upfront even when property is absent!
            ),
            (
                {
                    "type": "object",
                    "additionalProperties": {"type": "string", "$ref": "#/$defs/s"},
                },
                {},
            ),
            (
                {
                    "anyOf": [
                        {"type": "string"},
                        {"type": "integer", "exclusiveMaximum": 10},
                    ]
                },
                "already-matches-first-branch",
            ),
            ({"not": {"type": "null"}}, "ok"),
            ({"type": ["string", "null"]}, "ok"),
            ({"type": "array", "items": False}, []),
        ]
        for schema, sample in unsupported_schemas:
            with self.assertRaises(UnsupportedSchemaKeywordError, msg=repr(schema)):
                assert_supported_schema(schema)
            with self.assertRaises(UnsupportedSchemaKeywordError, msg=repr(schema)):
                validate_against_schema(sample, schema)


if __name__ == "__main__":
    unittest.main()

"""Unit tests for independent canonicalization and SHA-256 semantic identities."""

from __future__ import annotations

import json
import unittest
from copy import deepcopy
from pathlib import Path

from claimlint_ref.canonical import (
    canonical_json,
    digest_claim_spec,
    digest_evaluation_context,
    digest_evidence_set,
    digest_resolution_result,
    sha256_hex,
)

REPO_ROOT = Path(__file__).resolve().parents[3]


def load_json(rel: str):
    return json.loads((REPO_ROOT / rel).read_text(encoding="utf-8"))


def permute_keys(obj):
    if isinstance(obj, list):
        return [permute_keys(x) for x in obj]
    if isinstance(obj, dict):
        return {k: permute_keys(v) for k, v in reversed(list(obj.items()))}
    return obj


def _compute_vector_digest(kind: str, value) -> str:
    if kind == "rawCanonicalJson":
        return sha256_hex(canonical_json(value))
    if kind == "claimSpec":
        return digest_claim_spec(value)
    if kind == "evidenceSet":
        return digest_evidence_set(value)
    if kind == "evaluationContext":
        return digest_evaluation_context(value)
    if kind == "semanticResolution":
        return digest_resolution_result(value)
    raise ValueError(f"Unknown canonical vector kind: {kind}")


class CanonicalIdentityTests(unittest.TestCase):
    def test_cross_language_canonical_v1_vectors(self) -> None:
        payload = load_json("canonical/v1/vectors.json")
        self.assertEqual(payload["schemaVersion"], "1.0")
        for vector in payload["vectors"]:
            for idx, variant in enumerate(vector["variants"]):
                self.assertEqual(
                    _compute_vector_digest(vector["kind"], variant),
                    vector["expectedSha256"],
                    f"{vector['id']} variant[{idx}]",
                )
            for idx, item in enumerate(vector["distinct"]):
                actual = _compute_vector_digest(vector["kind"], item["value"])
                self.assertNotEqual(
                    actual,
                    vector["expectedSha256"],
                    f"{vector['id']} distinct[{idx}]",
                )
                if "expectedSha256" in item:
                    self.assertEqual(actual, item["expectedSha256"])

    def test_baseline_example_digests(self) -> None:
        hardened = load_json("examples/hardened-demo.json")
        broken = load_json("examples/broken-demo.json")
        self.assertEqual(
            digest_claim_spec(hardened),
            "75f3ffc4132bdacb086f6e1582492032969180b39efb75d0449e6cd3baf47663",
        )
        self.assertEqual(
            digest_claim_spec(broken),
            "c7d95f6cba97486bf8f360655e95e7a565a1c4011feaf545dfe9fedfaf2a6010",
        )

    def test_key_permutation_source_order_and_offset_invariance(self) -> None:
        hardened = load_json("examples/hardened-demo.json")
        base_digest = digest_claim_spec(hardened)

        permuted = permute_keys(deepcopy(hardened))
        permuted["sources"].reverse()
        permuted["timing"]["settlementAt"] = "2027-02-04T05:30:00+05:30"
        self.assertEqual(digest_claim_spec(permuted), base_digest)

    def test_utf16_code_unit_key_sorting(self) -> None:
        obj = {"\ue000": 1, "\U00010000": 2}
        self.assertEqual(canonical_json(obj), '{"\U00010000":2,"\ue000":1}')

    def test_evidence_and_context_edge_cases(self) -> None:
        ev = load_json("examples/evidence/exact-strike.json")
        base = digest_evidence_set(ev)

        no_events = {"observations": deepcopy(ev["observations"])}
        self.assertEqual(digest_evidence_set(no_events), base)

        duplicated = {
            "observations": [deepcopy(ev["observations"][0]), deepcopy(ev["observations"][0])],
            "events": [],
        }
        self.assertEqual(digest_evidence_set(duplicated), base)

        conflicting = {
            "observations": [
                deepcopy(ev["observations"][0]),
                {**deepcopy(ev["observations"][0]), "value": "32000"},
            ],
            "events": [],
        }
        self.assertNotEqual(digest_evidence_set(conflicting), base)

        ctx_utc = {"asOf": "2027-02-05T12:00:00Z"}
        ctx_offset = {"asOf": "2027-02-05T17:30:00+05:30"}
        ctx_attempt = {
            "asOf": "2027-02-05T12:00:00Z",
            "settlementAttemptAt": "2027-02-05T12:00:00Z",
        }
        self.assertEqual(digest_evaluation_context(ctx_utc), digest_evaluation_context(ctx_offset))
        self.assertNotEqual(digest_evaluation_context(ctx_utc), digest_evaluation_context(ctx_attempt))

    def test_resolution_semantic_digest_ignores_engine_version(self) -> None:
        r1 = {
            "engineVersion": "0.1.1-pyref",
            "status": "NO",
            "terminal": True,
            "payout": {"currency": "USD", "amount": "0"},
            "reasonCodes": ["CONDITION_EVALUATED"],
            "evidenceUsed": ["b", "a", "a"],
        }
        r2 = {
            "engineVersion": "9.9.9",
            "status": "NO",
            "terminal": True,
            "payout": {"currency": "USD", "amount": "0"},
            "reasonCodes": ["CONDITION_EVALUATED"],
            "evidenceUsed": ["a", "b"],
        }
        self.assertEqual(digest_resolution_result(r1), digest_resolution_result(r2))


class CanonicalEdgeParityTests(unittest.TestCase):
    def test_canonical_json_and_entity_edges_match_typescript(self) -> None:
        from copy import deepcopy
        import json
        from pathlib import Path
        from claimlint_ref.canonical import (
            canonical_claim_spec,
            canonical_evaluation_context,
            canonical_evidence_set,
            canonical_json,
            digest_claim_spec,
            digest_evaluation_context,
            digest_evidence_set,
            sha256_hex,
        )

        # 1. Empty key/string ordering + mixed BMP & surrogate-pair UTF-16 code-unit key sorting
        edge_raw_empty = {
            "": "",
            "z": 1,
            "a": {
                "": "empty",
                "\uffff": 3,
                "\ue000": 2,
                "\U0001f600": 1,
            },
        }
        self.assertEqual(
            canonical_json(edge_raw_empty),
            '{"":"","a":{"":"empty","\U0001f600":1,"\ue000":2,"\uffff":3},"z":1}',
        )
        self.assertEqual(
            sha256_hex(canonical_json(edge_raw_empty)),
            "85262643048f9dd5ad625ad58def99e409ba626a79b9281f8f6048507788ae62",
        )

        # 2. Optional key omitted vs explicit null in raw canonical JSON helpers
        self.assertEqual(canonical_json({"a": 1}), '{"a":1}')
        self.assertEqual(
            sha256_hex(canonical_json({"a": 1})),
            "015abd7f5cc57a2dd94b7590f04ad8084273905ee33ec5cebeae62276a97f862",
        )
        self.assertEqual(canonical_json({"a": 1, "b": None}), '{"a":1,"b":null}')
        self.assertEqual(
            sha256_hex(canonical_json({"a": 1, "b": None})),
            "46e0ff59f6164548317489fbea1133a48f7a83c325c3535e44559c9619afb76b",
        )

        # 3. Array order preserved while nested object keys are canonicalized
        raw_arr = [{"z": 1, "a": 2}, {"b": 1, "a": 0}]
        self.assertEqual(canonical_json(raw_arr), '[{"a":2,"z":1},{"a":0,"b":1}]')
        self.assertEqual(
            sha256_hex(canonical_json(raw_arr)),
            "02ff02e890d95abac31aa7d50e0b8410d47d9c515426159641fd99df084e4532",
        )

        # 4. Deeply nested object key ordering
        raw_deep = {"d": {"c": {"b": {"a": ""}}}}
        self.assertEqual(canonical_json(raw_deep), '{"d":{"c":{"b":{"a":""}}}}')
        self.assertEqual(
            sha256_hex(canonical_json(raw_deep)),
            "8eafe28bc0575ffdb16bf1ad435a10b44999756e99d6b2dca1807beca4e536b4",
        )

        # 5. EvidenceSet duplicate coalescing (across offset normalizations) vs same-ID conflicts,
        # plus >2^53 decimal string exactness.
        obs_base = {
            "id": "o1",
            "sourceId": "issuer",
            "entityId": "northstar",
            "metricId": "cloud-net-sales",
            "definitionId": "cloud-net-sales-v1",
            "value": "90071992547409931234567890.000000001",
            "unit": "USD_billion",
            "reportingPeriod": {
                "id": "FY2026-Q4",
                "start": "2026-10-01T00:00:00Z",
                "end": "2027-01-01T00:00:00Z",
                "calendar": "northstar-fiscal-2026-v1",
            },
            "publishedAt": "2027-01-20T05:30:00.500000000+05:30",
            "availableAt": "2027-01-20T00:01:00Z",
            "status": "final",
        }
        obs_dup = deepcopy(obs_base)
        obs_dup["publishedAt"] = "2027-01-20T00:00:00.5Z"
        ev_dup = {"observations": [obs_base, obs_dup], "events": []}
        self.assertEqual(len(canonical_evidence_set(ev_dup)["observations"]), 1)
        self.assertEqual(
            digest_evidence_set(ev_dup),
            "c8b83c13a791bd5c4675d9f8adf5dbcd42b94d946d7cb70ef3af2d3355a4a7f9",
        )

        obs_conflict = deepcopy(obs_dup)
        obs_conflict["value"] = "90071992547409931234567890.000000002"
        ev_conflict = {"observations": [obs_base, obs_conflict], "events": []}
        self.assertEqual(len(canonical_evidence_set(ev_conflict)["observations"]), 2)
        self.assertEqual(
            digest_evidence_set(ev_conflict),
            "77d4046a03821141d60829640367eb362f2a0ed2ab7e14bb715f495de501a9e2",
        )

        # 6. EvaluationContext & ClaimSpec timestamp offset + fractional zero normalization
        ctx_frac = {"asOf": "2027-02-04T05:30:00.250000000+05:30"}
        self.assertEqual(
            canonical_json(canonical_evaluation_context(ctx_frac)),
            '{"asOf":"2027-02-04T00:00:00.25Z"}',
        )
        self.assertEqual(
            digest_evaluation_context(ctx_frac),
            "44236230bcf81302bf241cb52becb5f9561bf73a0b6e0d97ac21914ff48b53bf",
        )

        hardened = json.loads(
            (Path(__file__).resolve().parents[3] / "examples" / "hardened-demo.json").read_text(
                encoding="utf-8"
            )
        )
        utc_spec = deepcopy(hardened)
        utc_spec["condition"]["strike"] = "90071992547409931234567890.000000001"
        offset_spec = deepcopy(utc_spec)
        offset_spec["timing"]["observationStart"] = "2026-10-01T05:30:00.000000000+05:30"
        offset_spec["reference"]["reportingPeriod"]["start"] = "2026-09-30T19:00:00-05:00"
        self.assertEqual(digest_claim_spec(utc_spec), digest_claim_spec(offset_spec))
        self.assertEqual(
            canonical_claim_spec(offset_spec)["condition"]["strike"],
            "90071992547409931234567890.000000001",
        )


if __name__ == "__main__":
    unittest.main()

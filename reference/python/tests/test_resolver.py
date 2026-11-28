"""Unit tests for independent Python V1 resolver semantics."""

from __future__ import annotations

import json
import unittest
from copy import deepcopy
from pathlib import Path

from claimlint_ref.resolver import resolve

REPO_ROOT = Path(__file__).resolve().parents[3]


def load_hardened() -> dict:
    return json.loads(
        (REPO_ROOT / "examples/hardened-demo.json").read_text(encoding="utf-8")
    )


def make_obs(spec: dict, **overrides) -> dict:
    obs = {
        "id": "obs-1",
        "sourceId": "issuer",
        "entityId": spec["reference"]["entityId"],
        "metricId": spec["reference"]["metricId"],
        "definitionId": spec["reference"]["definitionId"],
        "value": "32",
        "unit": spec["reference"]["unit"],
        "reportingPeriod": deepcopy(spec["reference"]["reportingPeriod"]),
        "publishedAt": "2027-01-20T00:00:00Z",
        "availableAt": "2027-01-20T00:01:00Z",
        "status": "final",
    }
    obs.update(overrides)
    return obs


class ResolverTests(unittest.TestCase):
    def test_all_six_comparators(self) -> None:
        spec = load_hardened()
        ctx = {"asOf": spec["timing"]["settlementAt"]}
        matrix = [
            (">", "NO", "NO", "YES"),
            (">=", "NO", "YES", "YES"),
            ("<", "YES", "NO", "NO"),
            ("<=", "YES", "YES", "NO"),
            ("==", "NO", "YES", "NO"),
            ("!=", "YES", "NO", "YES"),
        ]
        for op, below, exact, above in matrix:
            for val, expected in (("30", below), ("31", exact), ("32", above)):
                s = deepcopy(spec)
                s["condition"]["comparator"] = op
                res = resolve(s, {"observations": [make_obs(s, value=val)], "events": []}, ctx)
                self.assertEqual(res["status"], expected, f"{op} {val}")
                self.assertTrue(res["terminal"])

    def test_precedence_and_replacement_activation(self) -> None:
        spec = load_hardened()
        ctx = {"asOf": spec["timing"]["settlementAt"]}
        res = resolve(
            spec,
            {
                "observations": [
                    make_obs(spec, id="p", sourceId="issuer", value="32"),
                    make_obs(spec, id="s", sourceId="registry", value="1"),
                ],
                "events": [],
            },
            ctx,
        )
        self.assertEqual(res["status"], "YES")
        self.assertEqual(res["evidenceUsed"], ["p"])

        outage_after = {
            "id": "evt-late-outage",
            "sourceId": "issuer",
            "entityId": spec["reference"]["entityId"],
            "metricId": spec["reference"]["metricId"],
            "type": "sourceOutage",
            "occurredAt": "2027-01-25T00:00:00Z",
            "availableAt": "2027-01-25T00:00:00Z",
        }
        res_cached = resolve(
            spec,
            {
                "observations": [
                    make_obs(spec, id="p"),
                    make_obs(spec, id="b", sourceId="archive", value="1"),
                ],
                "events": [outage_after],
            },
            ctx,
        )
        self.assertEqual(res_cached["status"], "YES")
        self.assertEqual(res_cached["evidenceUsed"], ["evt-late-outage", "p"])

        # True fallback: primary outage before backup available, no cached primary
        outage_early = {
            "id": "evt-early-outage",
            "sourceId": "issuer",
            "entityId": spec["reference"]["entityId"],
            "metricId": spec["reference"]["metricId"],
            "type": "sourceOutage",
            "occurredAt": "2027-01-10T00:00:00Z",
            "availableAt": "2027-01-10T00:00:00Z",
        }
        res_fallback = resolve(
            spec,
            {
                "observations": [
                    make_obs(spec, id="p"),
                    make_obs(spec, id="b", sourceId="archive", value="32"),
                ],
                "events": [outage_early],
            },
            ctx,
        )
        self.assertEqual(res_fallback["status"], "YES")
        self.assertEqual(res_fallback["evidenceUsed"], ["b", "evt-early-outage"])

    def test_revisions_finality_and_provisional(self) -> None:
        spec = load_hardened()
        ctx = {"asOf": spec["timing"]["settlementAt"]}
        p1 = make_obs(spec, id="v1", value="32", status="final")
        p2 = make_obs(
            spec,
            id="v2",
            revises="v1",
            value="30",
            status="provisional",
            publishedAt="2027-01-21T00:00:00Z",
            availableAt="2027-01-21T00:01:00Z",
        )
        p3 = make_obs(
            spec,
            id="v3",
            revises="v2",
            value="29",
            status="final",
            publishedAt="2027-01-22T00:00:00Z",
            availableAt="2027-01-22T00:01:00Z",
        )
        res = resolve(spec, {"observations": [p3, p1, p2], "events": []}, ctx)
        self.assertEqual(res["status"], "NO")
        self.assertEqual(res["evidenceUsed"], ["v1", "v2", "v3"])

        # Provisional child alone under finalOnly does not replace final parent
        res_prov_child = resolve(spec, {"observations": [p1, p2], "events": []}, ctx)
        self.assertEqual(res_prov_child["status"], "YES")
        self.assertEqual(res_prov_child["evidenceUsed"], ["v1"])

        # Provisional policies: accept vs review
        spec_accept = deepcopy(spec)
        spec_accept["policies"]["provisional"] = "accept"
        res_accept = resolve(
            spec_accept,
            {"observations": [make_obs(spec, status="provisional", value="32")], "events": []},
            ctx,
        )
        self.assertEqual(res_accept["status"], "YES")

        spec_rev = deepcopy(spec)
        spec_rev["policies"]["provisional"] = "review"
        res_rev = resolve(
            spec_rev,
            {"observations": [make_obs(spec, status="provisional", value="32")], "events": []},
            ctx,
        )
        self.assertEqual(res_rev["status"], "REVIEW_REQUIRED")
        self.assertEqual(res_rev["reasonCodes"], ["PROVISIONAL_REVIEW"])

    def test_post_finality_and_latest_until_settlement(self) -> None:
        spec = load_hardened()
        spec_late = deepcopy(spec)
        spec_late["policies"]["corrections"] = "latestUntilSettlement"

        p1 = make_obs(spec, id="v1", value="32")
        p_between = make_obs(
            spec,
            id="v2",
            revises="v1",
            value="30",
            publishedAt="2027-01-28T00:00:00Z",
            availableAt="2027-02-03T12:00:00Z",
        )
        ctx = {"asOf": "2027-02-10T00:00:00Z"}
        self.assertEqual(
            resolve(spec, {"observations": [p1, p_between], "events": []}, ctx)["status"],
            "YES",
        )
        self.assertEqual(
            resolve(spec_late, {"observations": [p1, p_between], "events": []}, ctx)["status"],
            "NO",
        )

    def test_invalid_inputs_contingencies_and_review_routes(self) -> None:
        spec = load_hardened()
        self.assertEqual(
            resolve({}, {"observations": []}, {"asOf": "2027-02-04T00:00:00Z"})["status"],
            "INVALID_SPEC",
        )
        ev_err = resolve(spec, {}, {"asOf": "2027-02-04T00:00:00Z"})
        self.assertEqual(ev_err["reasonCodes"], ["INVALID_EVIDENCE"])
        ctx_err = resolve(
            spec,
            {"observations": []},
            {"asOf": "2027-02-04T00:00:00Z", "settlementAttemptAt": "2027-02-05T00:00:00Z"},
        )
        self.assertEqual(ctx_err["reasonCodes"], ["INVALID_CONTEXT"])

        miss = resolve(spec, {"observations": []}, {"asOf": spec["timing"]["settlementAt"]})
        self.assertEqual(miss["status"], "REVIEW_REQUIRED")
        self.assertEqual(miss["reviewProcessId"], "synthetic-review-v1")

        # Contingency outcomes vs conflict
        spec_cont = deepcopy(spec)
        spec_cont["policies"]["corporateAction"] = "yes"
        spec_cont["policies"]["calendarChange"] = "no"
        evt1 = {
            "id": "e1",
            "sourceId": "issuer",
            "entityId": "northstar",
            "type": "corporateAction",
            "occurredAt": "2026-12-01T00:00:00Z",
            "availableAt": "2026-12-01T00:00:00Z",
        }
        evt2 = {
            "id": "e2",
            "sourceId": "issuer",
            "entityId": "northstar",
            "type": "calendarChange",
            "occurredAt": "2026-12-02T00:00:00Z",
            "availableAt": "2026-12-02T00:00:00Z",
        }
        self.assertEqual(
            resolve(spec_cont, {"observations": [make_obs(spec)], "events": [evt1]}, {"asOf": "2027-02-05T00:00:00Z"})["reasonCodes"],
            ["CONTINGENCY_OUTCOME"],
        )
        self.assertEqual(
            resolve(spec_cont, {"observations": [make_obs(spec)], "events": [evt1, evt2]}, {"asOf": "2027-02-05T00:00:00Z"})["reasonCodes"],
            ["CONTINGENCY_POLICY_CONFLICT"],
        )

    def test_spec_gap_and_differential_edge_cases(self) -> None:
        spec = load_hardened()
        ctx = {"asOf": spec["timing"]["settlementAt"]}

        # Premature observation (< observationEnd) alone is rejected cleanly,
        # yet remains a valid ancestor anchor for an in-window correction.
        prem = make_obs(
            spec,
            id="obs-prem",
            value="999",
            publishedAt="2026-12-15T00:00:00Z",
            availableAt="2026-12-15T00:00:00Z",
        )
        prem_only = resolve(spec, {"observations": [prem], "events": []}, ctx)
        self.assertEqual(prem_only["status"], "REVIEW_REQUIRED")
        self.assertEqual(prem_only["reasonCodes"], ["MISSING_DATA_REVIEW"])

        in_win_rev = make_obs(
            spec,
            id="obs-fix",
            revises="obs-prem",
            value="32",
            publishedAt="2027-02-01T00:00:00Z",
            availableAt="2027-02-01T00:00:00Z",
        )
        rev_over_prem = resolve(spec, {"observations": [prem, in_win_rev], "events": []}, ctx)
        self.assertEqual(rev_over_prem["status"], "YES")
        self.assertEqual(rev_over_prem["reasonCodes"], ["CONDITION_EVALUATED"])
        self.assertEqual(rev_over_prem["evidenceUsed"], ["obs-fix", "obs-prem"])

        # Same-source conflict code depends on sourceConflict mode.
        s_prec = deepcopy(spec)
        s_prec["policies"]["sourceConflict"] = "precedence"
        same_a = make_obs(spec, id="a", value="30")
        same_b = make_obs(spec, id="b", value="32")
        self.assertEqual(
            resolve(s_prec, {"observations": [same_a, same_b], "events": []}, ctx)["reasonCodes"],
            ["SAME_SOURCE_CONFLICT"],
        )
        s_rev = deepcopy(spec)
        s_rev["policies"]["sourceConflict"] = "review"
        self.assertEqual(
            resolve(s_rev, {"observations": [same_a, same_b], "events": []}, ctx)["reasonCodes"],
            ["SOURCE_CONFLICT_REVIEW"],
        )
        s_unset = deepcopy(spec)
        s_unset["policies"].pop("sourceConflict", None)
        self.assertEqual(
            resolve(s_unset, {"observations": [same_a, same_b], "events": []}, ctx)["reasonCodes"],
            ["SOURCE_CONFLICT_POLICY_MISSING"],
        )

        # corrections=None fires CORRECTIONS_POLICY_MISSING before chain validation,
        # whereas corrections='review' validates all revision chains first.
        orphan = make_obs(spec, id="orphan", revises="does-not-exist", value="32")
        s_no_corr = deepcopy(spec)
        s_no_corr["policies"].pop("corrections", None)
        self.assertEqual(
            resolve(s_no_corr, {"observations": [orphan], "events": []}, ctx)["reasonCodes"],
            ["CORRECTIONS_POLICY_MISSING"],
        )
        s_rev_corr = deepcopy(spec)
        s_rev_corr["policies"]["corrections"] = "review"
        self.assertEqual(
            resolve(s_rev_corr, {"observations": [orphan], "events": []}, ctx)["reasonCodes"],
            ["EVIDENCE_INTEGRITY"],
        )

    def test_validated_parent_lineage_and_contingency_outage_edge_cases(self) -> None:
        spec = load_hardened()
        ctx = {"asOf": spec["timing"]["settlementAt"]}

        parent = make_obs(spec, id="o1", value="32")
        child = make_obs(
            spec,
            id="o2",
            revises="o1",
            value="32",
            publishedAt="2027-01-21T00:00:00Z",
            availableAt="2027-01-21T00:01:00Z",
        )
        other_prov = make_obs(
            spec,
            id="o3",
            sourceId="registry",
            value="30",
            status="provisional",
            publishedAt="2027-01-20T00:00:00Z",
            availableAt="2027-01-20T00:01:00Z",
        )

        # Validated parent lineage propagates into PROVISIONAL_REVIEW, PROVISIONAL_POLICY_MISSING,
        # UNIT_POLICY_MISSING, and SAME_SOURCE_CONFLICT.
        s_prov_rev = deepcopy(spec)
        s_prov_rev["policies"]["sourceConflict"] = "review"
        s_prov_rev["policies"]["provisional"] = "review"
        res_prov_rev = resolve(
            s_prov_rev,
            {"observations": [parent, child, other_prov], "events": []},
            ctx,
        )
        self.assertEqual(res_prov_rev["status"], "REVIEW_REQUIRED")
        self.assertEqual(res_prov_rev["reasonCodes"], ["PROVISIONAL_REVIEW"])
        self.assertEqual(res_prov_rev["evidenceUsed"], ["o1", "o3"])

        s_prov_missing = deepcopy(spec)
        s_prov_missing["policies"]["sourceConflict"] = "review"
        s_prov_missing["policies"].pop("provisional", None)
        res_prov_missing = resolve(
            s_prov_missing,
            {"observations": [parent, child, other_prov], "events": []},
            ctx,
        )
        self.assertEqual(res_prov_missing["status"], "UNDEFINED")
        self.assertEqual(res_prov_missing["reasonCodes"], ["PROVISIONAL_POLICY_MISSING"])
        self.assertEqual(res_prov_missing["evidenceUsed"], ["o1", "o3"])

        other_unit = make_obs(
            spec,
            id="o3",
            sourceId="registry",
            unit="USD",
            value="32000000000",
        )
        s_unit_missing = deepcopy(spec)
        s_unit_missing["policies"]["sourceConflict"] = "review"
        s_unit_missing["policies"].pop("units", None)
        res_unit_missing = resolve(
            s_unit_missing,
            {"observations": [parent, child, other_unit], "events": []},
            ctx,
        )
        self.assertEqual(res_unit_missing["status"], "UNDEFINED")
        self.assertEqual(res_unit_missing["reasonCodes"], ["UNIT_POLICY_MISSING"])
        self.assertEqual(res_unit_missing["evidenceUsed"], ["o1", "o3"])

        same_src_conflict = make_obs(spec, id="o3", value="30")
        res_same_src = resolve(
            spec,
            {"observations": [parent, child, same_src_conflict], "events": []},
            ctx,
        )
        self.assertEqual(res_same_src["status"], "UNDEFINED")
        self.assertEqual(res_same_src["reasonCodes"], ["SAME_SOURCE_CONFLICT"])
        self.assertEqual(res_same_src["evidenceUsed"], ["o1", "o2", "o3"])

        # CONTINGENCY_POLICY_CONFLICT precedes CONTINGENCY_REVIEW when yes + no + review mix.
        s_cont = deepcopy(spec)
        s_cont["policies"]["corporateAction"] = "yes"
        s_cont["policies"]["calendarChange"] = "no"
        s_cont["policies"]["definitionDrift"] = "review"
        evts = [
            {
                "id": "e-ca",
                "sourceId": "issuer",
                "entityId": "northstar",
                "type": "corporateAction",
                "occurredAt": "2026-12-01T00:00:00Z",
                "availableAt": "2026-12-01T00:00:00Z",
            },
            {
                "id": "e-cal",
                "sourceId": "issuer",
                "entityId": "northstar",
                "type": "calendarChange",
                "occurredAt": "2026-12-02T00:00:00Z",
                "availableAt": "2026-12-02T00:00:00Z",
            },
            {
                "id": "e-dd",
                "sourceId": "issuer",
                "entityId": "northstar",
                "type": "definitionDrift",
                "occurredAt": "2026-12-03T00:00:00Z",
                "availableAt": "2026-12-03T00:00:00Z",
            },
        ]
        res_cont = resolve(
            s_cont,
            {"observations": [parent], "events": evts},
            {"asOf": "2027-02-05T00:00:00Z"},
        )
        self.assertEqual(res_cont["status"], "UNDEFINED")
        self.assertEqual(res_cont["reasonCodes"], ["CONTINGENCY_POLICY_CONFLICT"])

        # Outage occurring at exact availableAt retains cached observation; strictly before rejects it.
        outage_exact = {
            "id": "evt-eq",
            "sourceId": "issuer",
            "entityId": "northstar",
            "metricId": "cloud-net-sales",
            "type": "sourceOutage",
            "occurredAt": parent["availableAt"],
            "availableAt": parent["availableAt"],
        }
        res_eq = resolve(spec, {"observations": [parent], "events": [outage_exact]}, ctx)
        self.assertEqual(res_eq["status"], "YES")
        self.assertEqual(res_eq["evidenceUsed"], ["evt-eq", "o1"])

        # Global contingency route ordering (snap-20261128-596):
        # structural metric events precede observation definitionId mismatches across sources.
        s_cont_order = deepcopy(spec)
        s_cont_order["policies"]["sourceConflict"] = "review"
        s_cont_order["policies"].pop("metricDiscontinuation", None)
        s_cont_order["policies"].pop("definitionDrift", None)
        res_cont_order = resolve(
            s_cont_order,
            {
                "observations": [
                    make_obs(spec, id="obs-0", sourceId="issuer", definitionId="wrong-def"),
                ],
                "events": [
                    {
                        "id": "evt-2",
                        "sourceId": "registry",
                        "entityId": "northstar",
                        "metricId": "cloud-net-sales",
                        "type": "metricDiscontinuation",
                        "occurredAt": "2026-12-10T00:00:00Z",
                        "availableAt": "2026-12-10T00:00:00Z",
                    }
                ],
            },
            ctx,
        )
        self.assertEqual(res_cont_order["status"], "UNDEFINED")
        self.assertEqual(
            res_cont_order["reasonCodes"],
            ["METRIC_DISCONTINUATION_POLICY_MISSING"],
        )
        self.assertEqual(res_cont_order["evidenceUsed"], ["evt-2", "obs-0"])

        # Mismatched definitionId on an independent source does NOT suppress
        # SOURCE_REPLACEMENT_POLICY_MISSING on an outage-affected source (snap-20261128-2773).
        s_def_indep = deepcopy(spec)
        s_def_indep["policies"].pop("sourceConflict", None)
        s_def_indep["policies"].pop("sourceReplacement", None)
        res_def_indep = resolve(
            s_def_indep,
            {
                "observations": [
                    make_obs(
                        spec,
                        id="obs-0",
                        sourceId="registry",
                        definitionId="wrong-def",
                    ),
                ],
                "events": [
                    {
                        "id": "evt-0",
                        "sourceId": "issuer",
                        "entityId": "northstar",
                        "metricId": "cloud-net-sales",
                        "type": "sourceOutage",
                        "occurredAt": "2027-01-25T00:00:00Z",
                        "availableAt": "2027-01-25T00:00:00Z",
                    }
                ],
            },
            ctx,
        )
        self.assertEqual(res_def_indep["status"], "UNDEFINED")
        self.assertEqual(
            res_def_indep["reasonCodes"],
            ["SOURCE_REPLACEMENT_POLICY_MISSING"],
        )
        self.assertEqual(res_def_indep["evidenceUsed"], ["evt-0", "obs-0"])


if __name__ == "__main__":
    unittest.main()

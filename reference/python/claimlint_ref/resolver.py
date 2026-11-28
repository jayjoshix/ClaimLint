"""Independent Python V1 settlement resolver."""

from __future__ import annotations

from typing import Any

from .canonical import utf16_key
from .decimal_semantics import (
    USD_UNIT_POWERS,
    compare_decimal,
    convert_usd_value,
    round_decimal,
)
from .evidence import EvidenceIntegrityError, prepare_visible_evidence
from .time_semantics import compare_time, normalize_instant, parse_instant_ns
from .validation import validate_claim, validate_context, validate_evidence

ENGINE_VERSION = "0.1.1-pyref"

_EVENT_TO_POLICY: dict[str, tuple[str, str]] = {
    "metricDiscontinuation": (
        "metricDiscontinuation",
        "METRIC_DISCONTINUATION_POLICY_MISSING",
    ),
    "definitionDrift": ("definitionDrift", "DEFINITION_DRIFT_POLICY_MISSING"),
    "calendarChange": ("calendarChange", "CALENDAR_CHANGE_POLICY_MISSING"),
    "corporateAction": ("corporateAction", "CORPORATE_ACTION_POLICY_MISSING"),
}


def _result(
    status: str,
    reason_code: str,
    evidence_used: list[str] | None = None,
    spec: dict[str, Any] | None = None,
    *,
    dispute_allowed: bool = True,
) -> dict[str, Any]:
    terminal = status in ("YES", "NO")
    out: dict[str, Any] = {
        "engineVersion": ENGINE_VERSION,
        "status": status,
        "terminal": terminal,
        "reasonCodes": [reason_code],
        "evidenceUsed": sorted(set(evidence_used or []), key=utf16_key),
    }
    if terminal and spec is not None:
        out["payout"] = {
            "currency": "USD",
            "amount": spec["payout"]["yes"] if status == "YES" else spec["payout"]["no"],
        }
    if (
        status == "REVIEW_REQUIRED"
        and dispute_allowed
        and spec is not None
        and "dispute" in spec.get("policies", {})
    ):
        out["reviewProcessId"] = spec["policies"]["dispute"]["processId"]
    return out


def _compare_condition(comparator: str, value: str, strike: str) -> bool:
    rel = compare_decimal(value, strike)
    if comparator == ">":
        return rel > 0
    if comparator == ">=":
        return rel >= 0
    if comparator == "<":
        return rel < 0
    if comparator == "<=":
        return rel <= 0
    if comparator == "==":
        return rel == 0
    if comparator == "!=":
        return rel != 0
    raise ValueError(f"Unsupported comparator: {comparator!r}")


def _periods_match(obs_period: dict[str, Any], ref_period: dict[str, Any]) -> bool:
    return (
        obs_period["id"] == ref_period["id"]
        and obs_period["calendar"] == ref_period["calendar"]
        and parse_instant_ns(obs_period["start"]) == parse_instant_ns(ref_period["start"])
        and parse_instant_ns(obs_period["end"]) == parse_instant_ns(ref_period["end"])
    )


def _units_revision_compatible(
    parent_unit: str, child_unit: str, units_policy: str | None
) -> bool:
    if parent_unit == child_unit:
        return True
    return (
        units_policy == "convertUSD"
        and parent_unit in USD_UNIT_POWERS
        and child_unit in USD_UNIT_POWERS
    )


def _validate_and_resolve_revisions(
    candidates: list[dict[str, Any]],
    premature_anchors: list[dict[str, Any]],
    units_policy: str | None,
    corrections_policy: str | None,
    provisional_policy: str | None,
    spec: dict[str, Any],
    extra_evidence_ids: list[str] | None = None,
) -> tuple[list[dict[str, Any]], dict[str, list[str]], list[str], dict[str, Any] | None]:
    """Check revision integrity across candidates; return surviving non-superseded heads."""
    by_id = {obs["id"]: obs for obs in premature_anchors}
    for obs in candidates:
        by_id[obs["id"]] = obs

    lineage_by_id: dict[str, list[str]] = {obs["id"]: [obs["id"]] for obs in candidates}
    correction_ids: list[str] = [obs["id"] for obs in candidates if "revises" in obs]
    extras = list(extra_evidence_ids or [])
    if correction_ids and corrections_policy is None:
        return [], {}, [], _result("UNDEFINED", "CORRECTIONS_POLICY_MISSING", [correction_ids[0]] + extras)

    validated_parent_ids: list[str] = []

    for obs in candidates:
        if "revises" not in obs:
            continue
        chain: list[str] = [obs["id"]]
        visited: set[str] = {obs["id"]}
        child = obs
        while "revises" in child:
            parent_id = child["revises"]
            parent = by_id.get(parent_id)
            if parent is None:
                return [], {}, validated_parent_ids, _result("UNDEFINED", "EVIDENCE_INTEGRITY", [obs["id"]] + validated_parent_ids + extras)
            if parent_id in visited:
                return [], {}, validated_parent_ids, _result("UNDEFINED", "EVIDENCE_INTEGRITY", [obs["id"]] + validated_parent_ids + extras)
            if parent["sourceId"] != child["sourceId"]:
                return [], {}, validated_parent_ids, _result("UNDEFINED", "EVIDENCE_INTEGRITY", [obs["id"]] + validated_parent_ids + extras)
            if not _units_revision_compatible(
                parent["unit"], child["unit"], units_policy
            ):
                return [], {}, validated_parent_ids, _result("UNDEFINED", "EVIDENCE_INTEGRITY", [obs["id"]] + validated_parent_ids + extras)
            if (
                compare_time(parent["publishedAt"], child["publishedAt"]) > 0
                or compare_time(parent["availableAt"], child["availableAt"]) > 0
            ):
                return [], {}, validated_parent_ids, _result("UNDEFINED", "EVIDENCE_INTEGRITY", [obs["id"]] + validated_parent_ids + extras)
            visited.add(parent_id)
            chain.append(parent_id)
            child = parent
        lineage_by_id[obs["id"]] = chain
        validated_parent_ids.extend(chain[1:])

    if correction_ids and corrections_policy == "review":
        all_chain_ids: list[str] = []
        for cid in correction_ids:
            all_chain_ids.extend(lineage_by_id[cid])
        return (
            [],
            {},
            validated_parent_ids,
            _result("REVIEW_REQUIRED", "CORRECTION_REVIEW", all_chain_ids + extras, spec),
        )

    # Under provisional='finalOnly', provisional revisions are inadmissible and
    # therefore cannot supersede an otherwise valid final parent; however, an
    # admissible final revision DOES transitively supersede provisional ancestors.
    active_candidates = [
        obs
        for obs in candidates
        if not (provisional_policy == "finalOnly" and obs["status"] == "provisional")
    ]
    superseded: set[str] = set()
    for obs in active_candidates:
        for ancestor_id in lineage_by_id[obs["id"]][1:]:
            superseded.add(ancestor_id)

    heads = [obs for obs in active_candidates if obs["id"] not in superseded]
    return heads, lineage_by_id, validated_parent_ids, None


def _evaluate_contingencies(
    routes: list[tuple[str, str, str]],
    policies: dict[str, Any],
    spec: dict[str, Any],
    extra_evidence_ids: list[str] | None = None,
) -> dict[str, Any] | None:
    """Resolve contingency routes (`policy_key`, `missing_code`, `evidence_id`)."""
    if not routes:
        return None

    extras = list(extra_evidence_ids or [])
    all_ids = [rid for _, _, rid in routes] + extras
    actions: list[str] = []
    for policy_key, missing_code, _ in routes:
        action = policies.get(policy_key)
        if action is None:
            return _result("UNDEFINED", missing_code, all_ids)
        actions.append(action)

    polarity_outcomes = {a for a in actions if a in ("yes", "no")}
    if len(polarity_outcomes) > 1:
        return _result("UNDEFINED", "CONTINGENCY_POLICY_CONFLICT", all_ids)

    if any(a == "review" for a in actions):
        return _result("REVIEW_REQUIRED", "CONTINGENCY_REVIEW", all_ids, spec)

    outcome = next(iter(polarity_outcomes))
    return _result(
        "YES" if outcome == "yes" else "NO",
        "CONTINGENCY_OUTCOME",
        all_ids,
        spec,
    )


def _is_unit_admissible(unit: str, ref_unit: str, units_policy: str | None) -> bool:
    """Return True if unit matches or can potentially convert via convertUSD."""
    if unit == ref_unit:
        return True
    if units_policy == "exact":
        return False
    return unit in USD_UNIT_POWERS and ref_unit in USD_UNIT_POWERS


def _is_obs_pre_viable(
    obs: dict[str, Any],
    ref_unit: str,
    obs_end_ns: int,
    pub_deadline_ns: int,
    det_ns: int,
    policies: dict[str, Any],
) -> bool:
    """Check whether a period/outage-retained obs keeps its source active for precedence/cached checks."""
    pub_ns = parse_instant_ns(obs["publishedAt"])
    if pub_ns < obs_end_ns:
        return False
    if pub_ns > pub_deadline_ns:
        late_policy = policies.get("latePublication")
        if late_policy == "reject":
            return False
        if late_policy == "acceptUntilDetermination" and pub_ns > det_ns:
            return False
    if not _is_unit_admissible(obs["unit"], ref_unit, policies.get("units")):
        return False
    if policies.get("provisional") == "finalOnly" and obs["status"] == "provisional":
        return False
    return True


def _resolve_validated(
    spec: dict[str, Any],
    evidence_input: dict[str, Any],
    context_input: dict[str, Any],
) -> dict[str, Any]:
    """Run deterministic V1 settlement resolution on already-validated inputs."""
    as_of_ns = parse_instant_ns(context_input["asOf"])
    if "settlementAttemptAt" in context_input:
        attempt_ns = parse_instant_ns(context_input["settlementAttemptAt"])
        if attempt_ns > as_of_ns:
            return _result("UNDEFINED", "INVALID_CONTEXT")
        decision_ns = attempt_ns
    else:
        decision_ns = as_of_ns

    timing = spec["timing"]
    settlement_ns = parse_instant_ns(timing["settlementAt"])
    if decision_ns < settlement_ns:
        return _result("PENDING", "SETTLEMENT_NOT_ELIGIBLE")

    policies: dict[str, Any] = spec["policies"]
    corrections_policy = policies.get("corrections")
    if corrections_policy == "freezeAtDetermination":
        cutoff_ns = parse_instant_ns(timing["determinationAt"])
    elif corrections_policy in ("latestUntilSettlement", "review"):
        cutoff_ns = settlement_ns
    else:
        cutoff_ns = decision_ns

    allow_usd_conversion = policies.get("units") == "convertUSD"
    try:
        visible_obs, visible_evts = prepare_visible_evidence(
            evidence_input,
            cutoff_ns,
            allow_usd_conversion,
        )
    except EvidenceIntegrityError:
        return _result("UNDEFINED", "EVIDENCE_INTEGRITY", [])

    ref = spec["reference"]
    obs_end_ns = parse_instant_ns(timing["observationEnd"])
    pub_deadline_ns = parse_instant_ns(timing["publicationDeadline"])
    det_ns = parse_instant_ns(timing["determinationAt"])

    sources_sorted = sorted(spec["sources"], key=lambda s: s["priority"])
    sources_by_id = {s["id"]: s for s in sources_sorted}
    source_priority = {s["id"]: s["priority"] for s in sources_sorted}

    applicable_evts = [
        evt
        for evt in visible_evts
        if evt["sourceId"] in sources_by_id
        and evt["entityId"] == ref["entityId"]
        and (evt.get("metricId") is None or evt.get("metricId") == ref["metricId"])
    ]

    outage_evts_by_source: dict[str, list[dict[str, Any]]] = {}
    structural_evts_by_source: dict[str, list[dict[str, Any]]] = {}
    for evt in applicable_evts:
        if evt["type"] in ("sourceOutage", "sourceReplacement"):
            outage_evts_by_source.setdefault(evt["sourceId"], []).append(evt)
        elif (
            evt["type"] in _EVENT_TO_POLICY
            and parse_instant_ns(evt["occurredAt"]) <= obs_end_ns
        ):
            structural_evts_by_source.setdefault(evt["sourceId"], []).append(evt)

    obs_by_source: dict[str, list[dict[str, Any]]] = {s["id"]: [] for s in sources_sorted}
    retained_outage_ids_by_source: dict[str, list[str]] = {}
    for obs in visible_obs:
        sid = obs["sourceId"]
        if sid not in sources_by_id:
            continue
        if obs["entityId"] != ref["entityId"] or obs["metricId"] != ref["metricId"]:
            continue
        if not _periods_match(obs["reportingPeriod"], ref["reportingPeriod"]):
            continue
        obs_avail_ns = parse_instant_ns(obs["availableAt"])
        source_outages = outage_evts_by_source.get(sid, [])
        if any(
            obs_avail_ns > parse_instant_ns(evt["occurredAt"])
            for evt in source_outages
        ):
            continue
        obs_by_source[sid].append(obs)
        if source_outages:
            retained_outage_ids_by_source[sid] = [evt["id"] for evt in source_outages]

    has_viable_obs: dict[str, bool] = {
        s["id"]: any(
            _is_obs_pre_viable(
                obs, ref["unit"], obs_end_ns, pub_deadline_ns, det_ns, policies
            )
            for obs in obs_by_source[s["id"]]
        )
        for s in sources_sorted
    }
    has_cached_valid_obs: dict[str, bool] = {
        s["id"]: any(
            obs["definitionId"] == ref["definitionId"]
            and _is_obs_pre_viable(
                obs, ref["unit"], obs_end_ns, pub_deadline_ns, det_ns, policies
            )
            for obs in obs_by_source[s["id"]]
        )
        for s in sources_sorted
    }
    has_indep_viable_obs = any(
        "replaces" not in s and has_cached_valid_obs[s["id"]]
        for s in sources_sorted
    )
    children_by_parent: dict[str, list[str]] = {}
    for s in sources_sorted:
        if "replaces" in s:
            children_by_parent.setdefault(s["replaces"], []).append(s["id"])

    # Determine source activation, replacement handling, and outage context.
    rep_policy = policies.get("sourceReplacement")
    activated_sources: set[str] = {
        s["id"] for s in sources_sorted if "replaces" not in s
    }
    activated_rep_ids: dict[str, list[str]] = {}
    indep_outage_ids_by_source: dict[str, list[str]] = {}
    handled_outage_ids: list[str] = []
    unhandled_rep_evts: list[dict[str, Any]] = []
    processed_down: set[str] = set()

    # Fixed-point activation: under fallback, any outage/replacement event on an active
    # source activates its declared replacements (even if cached evidence retained the parent).
    while True:
        changed = False
        for s in sources_sorted:
            sid = s["id"]
            if sid not in activated_sources or sid in processed_down:
                continue
            processed_down.add(sid)
            evts = outage_evts_by_source.get(sid, [])
            if not evts:
                continue
            e_ids = [e["id"] for e in evts]
            has_child = bool(children_by_parent.get(sid))

            if rep_policy == "fallback" and has_child:
                if has_viable_obs[sid]:
                    # Cached source remains active, yet replacement also activates under fallback.
                    if policies.get("sourceConflict") != "precedence":
                        handled_outage_ids.extend(e_ids)
                else:
                    handled_outage_ids.extend(e_ids)
                    indep_outage_ids_by_source[sid] = e_ids
                for child_id in children_by_parent[sid]:
                    if child_id not in activated_sources:
                        activated_sources.add(child_id)
                        changed = True
                    activated_rep_ids[child_id] = (
                        activated_rep_ids.get(sid, []) + e_ids
                    )
                continue

            if has_cached_valid_obs[sid]:
                continue

            has_rep_evt = any(e["type"] == "sourceReplacement" for e in evts)
            if has_indep_viable_obs:
                indep_outage_ids_by_source[sid] = e_ids
                handled_outage_ids.extend(e_ids)
            elif has_child or has_rep_evt:
                if rep_policy == "fallback":
                    handled_outage_ids.extend(e_ids)
                    indep_outage_ids_by_source[sid] = e_ids
                else:
                    unhandled_rep_evts.extend(evts)
            else:
                handled_outage_ids.extend(e_ids)
                indep_outage_ids_by_source[sid] = e_ids
        if not changed:
            break

    candidate_sources = [
        s for s in sources_sorted if s["id"] in activated_sources
    ]

    conflict_policy = policies.get("sourceConflict")
    unhandled_rep_sources = {e["sourceId"] for e in unhandled_rep_evts}
    win_sid: str | None = None
    if conflict_policy == "precedence":
        for s in candidate_sources:
            sid = s["id"]
            if has_viable_obs[sid] or structural_evts_by_source.get(sid):
                win_sid = sid
                break
            if sid in unhandled_rep_sources:
                break

    if win_sid is not None:
        eval_sources = [s for s in candidate_sources if s["id"] == win_sid]
        win_prio = source_priority[win_sid]
        win_self_outage = (
            [e["id"] for e in outage_evts_by_source.get(win_sid, [])]
            if not has_viable_obs[win_sid]
            else retained_outage_ids_by_source.get(win_sid, [])
        )
        eval_outage_ctx = (
            activated_rep_ids.get(win_sid, [])
            + win_self_outage
            + [
                eid
                for sid, eids in indep_outage_ids_by_source.items()
                if source_priority[sid] < win_prio
                for eid in eids
            ]
        )
    else:
        eval_sources = candidate_sources
        eval_outage_ctx = (
            list(handled_outage_ids)
            + [
                eid
                for s in eval_sources
                for eid in (
                    activated_rep_ids.get(s["id"], [])
                    + (
                        retained_outage_ids_by_source.get(s["id"], [])
                        if has_viable_obs[s["id"]]
                        else []
                    )
                )
            ]
            + [eid for eids in indep_outage_ids_by_source.values() for eid in eids]
        )

    # Contingency evaluation: unhandled replacement events + structural events + definitionId mismatches.
    contingency_routes: list[tuple[str, str, str]] = []
    seen_route_keys: set[tuple[str, str]] = set()

    def _add_route(policy_key: str, missing_code: str, eid: str) -> None:
        key = (policy_key, eid)
        if key not in seen_route_keys:
            seen_route_keys.add(key)
            contingency_routes.append((policy_key, missing_code, eid))

    eval_source_ids = [s["id"] for s in eval_sources]
    eval_source_id_set = set(eval_source_ids)
    for evt in sorted(
        (e for e in unhandled_rep_evts if e["sourceId"] in eval_source_id_set),
        key=lambda e: utf16_key(e["id"]),
    ):
        _add_route("sourceReplacement", "SOURCE_REPLACEMENT_POLICY_MISSING", evt["id"])

    for evt in sorted(
        (
            e
            for sid in eval_source_ids
            for e in structural_evts_by_source.get(sid, [])
        ),
        key=lambda e: utf16_key(e["id"]),
    ):
        pk, mc = _EVENT_TO_POLICY[evt["type"]]
        _add_route(pk, mc, evt["id"])

    for obs in sorted(
        (
            o
            for sid in eval_source_ids
            for o in obs_by_source[sid]
            if o["definitionId"] != ref["definitionId"]
        ),
        key=lambda o: utf16_key(o["id"]),
    ):
        _add_route("definitionDrift", "DEFINITION_DRIFT_POLICY_MISSING", obs["id"])

    cont_res = _evaluate_contingencies(
        contingency_routes,
        policies,
        spec,
        eval_outage_ctx,
    )
    if cont_res is not None:
        return cont_res

    def _extra_for_obs(sid: str) -> list[str]:
        if win_sid is not None:
            return eval_outage_ctx
        # Non-precedence or no winner: combine source's outage/replacement context + higher/indep outages.
        return eval_outage_ctx + activated_rep_ids.get(sid, []) + (
            retained_outage_ids_by_source.get(sid, []) if has_viable_obs[sid] else []
        )

    # Global Pass 1: Publication timing (premature vs late) in canonical id order
    post_pub_obs: list[dict[str, Any]] = []
    premature_obs: list[dict[str, Any]] = []
    premature_ids: set[str] = set()
    late_policy = policies.get("latePublication")

    eval_pool = sorted(
        (obs for s in eval_sources for obs in obs_by_source[s["id"]]),
        key=lambda o: utf16_key(o["id"]),
    )
    for obs in eval_pool:
        extras = _extra_for_obs(obs["sourceId"])
        pub_ns = parse_instant_ns(obs["publishedAt"])
        if pub_ns < obs_end_ns:
            premature_ids.add(obs["id"])
            premature_obs.append(obs)
            continue
        if pub_ns > pub_deadline_ns:
            if late_policy is None:
                return _result(
                    "UNDEFINED",
                    "LATE_PUBLICATION_POLICY_MISSING",
                    [obs["id"]] + extras,
                )
            if late_policy == "review":
                return _result(
                    "REVIEW_REQUIRED",
                    "LATE_PUBLICATION_REVIEW",
                    [obs["id"]] + extras,
                    spec,
                )
            if late_policy == "reject":
                continue
            if pub_ns > det_ns:
                continue
        post_pub_obs.append(obs)

    # Keep candidates in canonical observation ID order through passes 2..5
    # (pass 6 sorts surviving heads by source priority).
    units_policy = policies.get("units")
    unit_filtered: list[dict[str, Any]] = [
        obs
        for obs in post_pub_obs
        if _is_unit_admissible(obs["unit"], ref["unit"], units_policy)
    ]

    # Global Pass 3: Revision chain validation (premature observations remain usable as parent anchors)
    prov_policy = policies.get("provisional")
    heads, lineage, validated_parent_ids, rev_err = _validate_and_resolve_revisions(
        unit_filtered,
        premature_obs,
        units_policy,
        corrections_policy,
        prov_policy,
        spec,
        eval_outage_ctx,
    )
    if rev_err is not None:
        return rev_err

    # Global Pass 4: Provisional status check on surviving heads
    for obs in heads:
        if obs["status"] == "provisional":
            extras = _extra_for_obs(obs["sourceId"])
            if prov_policy is None:
                return _result(
                    "UNDEFINED",
                    "PROVISIONAL_POLICY_MISSING",
                    lineage[obs["id"]] + validated_parent_ids + extras,
                )
            if prov_policy == "review":
                return _result(
                    "REVIEW_REQUIRED",
                    "PROVISIONAL_REVIEW",
                    lineage[obs["id"]] + validated_parent_ids + extras,
                    spec,
                )

    # Global Pass 5: Missing unit policy check when USD conversion would be required
    if units_policy is None:
        for obs in heads:
            if obs["unit"] != ref["unit"]:
                extras = _extra_for_obs(obs["sourceId"])
                return _result(
                    "UNDEFINED",
                    "UNIT_POLICY_MISSING",
                    lineage[obs["id"]] + validated_parent_ids + extras,
                )

    # Global Pass 6: Normalization, same-source / cross-source conflict checks, and evaluation
    rounding = policies.get("rounding")

    def _normalize_scalar(obs: dict[str, Any]) -> str:
        val = obs["value"]
        if obs["unit"] != ref["unit"]:
            val = convert_usd_value(val, obs["unit"], ref["unit"])
        if rounding is not None:
            val = round_decimal(val, rounding["decimalPlaces"], rounding["mode"])
        return val

    if heads:
        heads.sort(key=lambda o: (source_priority[o["sourceId"]], utf16_key(o["id"])))
        normalized_pairs = [(o, _normalize_scalar(o)) for o in heads]
        distinct_all = {val for _, val in normalized_pairs}
        if len(distinct_all) > 1:
            used_all = (
                [uid for o in heads for uid in lineage[o["id"]]]
                + validated_parent_ids
                + eval_outage_ctx
            )
            if conflict_policy == "precedence":
                return _result("UNDEFINED", "SAME_SOURCE_CONFLICT", used_all)
            if conflict_policy == "review":
                return _result(
                    "REVIEW_REQUIRED", "SOURCE_CONFLICT_REVIEW", used_all, spec
                )
            return _result("UNDEFINED", "SOURCE_CONFLICT_POLICY_MISSING", used_all)

        chosen_obs, chosen_val = normalized_pairs[0]
        used = (
            lineage[chosen_obs["id"]]
            + validated_parent_ids
            + _extra_for_obs(chosen_obs["sourceId"])
        )
        satisfied = _compare_condition(
            spec["condition"]["comparator"],
            chosen_val,
            spec["condition"]["strike"],
        )
        return _result(
            "YES" if satisfied else "NO",
            "CONDITION_EVALUATED",
            used,
            spec,
        )

    missing_policy = policies.get("missingData")
    if missing_policy == "yes":
        return _result("YES", "MISSING_DATA_OUTCOME", handled_outage_ids, spec)
    if missing_policy == "no":
        return _result("NO", "MISSING_DATA_OUTCOME", handled_outage_ids, spec)
    if missing_policy == "review":
        return _result("REVIEW_REQUIRED", "MISSING_DATA_REVIEW", handled_outage_ids, spec)
    return _result("UNDEFINED", "MISSING_DATA_POLICY_MISSING", handled_outage_ids)


def resolve(claim_input: Any, evidence_input: Any, context_input: Any) -> dict[str, Any]:
    """Independently resolve a ClaimLint v1.0 specification against evidence and time."""
    claim_check = validate_claim(claim_input)
    if not claim_check["valid"]:
        return _result("INVALID_SPEC", "SPEC_INVALID")

    ev_check = validate_evidence(evidence_input)
    if not ev_check["valid"]:
        return _result("UNDEFINED", "INVALID_EVIDENCE")

    ctx_check = validate_context(context_input)
    if not ctx_check["valid"]:
        return _result("UNDEFINED", "INVALID_CONTEXT")

    return _resolve_validated(claim_input, evidence_input, context_input)

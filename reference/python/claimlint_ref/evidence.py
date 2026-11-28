"""Evidence cutoff filtering, integrity checking, and ingestion-alias coalescing."""

from __future__ import annotations

from copy import deepcopy
from typing import Any

from .canonical import canonical_json, utf16_key
from .decimal_semantics import USD_UNIT_POWERS, convert_usd_value
from .time_semantics import normalize_instant, parse_instant_ns


class EvidenceIntegrityError(Exception):
    """Raised when visible evidence violates identity or temporal integrity."""

    def __init__(self, evidence_ids: list[str], message: str) -> None:
        super().__init__(message)
        self.evidence_ids = sorted(set(evidence_ids), key=utf16_key)


def _normalize_observation(obs: dict[str, Any]) -> dict[str, Any]:
    copy = deepcopy(obs)
    copy["reportingPeriod"] = {
        "id": obs["reportingPeriod"]["id"],
        "start": normalize_instant(obs["reportingPeriod"]["start"]),
        "end": normalize_instant(obs["reportingPeriod"]["end"]),
        "calendar": obs["reportingPeriod"]["calendar"],
    }
    copy["publishedAt"] = normalize_instant(obs["publishedAt"])
    copy["availableAt"] = normalize_instant(obs["availableAt"])
    return copy


def _normalize_event(evt: dict[str, Any]) -> dict[str, Any]:
    copy = deepcopy(evt)
    copy["occurredAt"] = normalize_instant(evt["occurredAt"])
    copy["availableAt"] = normalize_instant(evt["availableAt"])
    return copy


def _same_id_observation_key(obs: dict[str, Any], allow_usd_conversion: bool) -> str:
    payload = deepcopy(obs)
    payload.pop("id", None)
    if allow_usd_conversion and payload["unit"] in USD_UNIT_POWERS:
        payload["value"] = convert_usd_value(payload["value"], payload["unit"], "USD")
        payload["unit"] = "USD"
    return canonical_json(payload)


def _same_id_event_key(evt: dict[str, Any]) -> str:
    payload = deepcopy(evt)
    payload.pop("id", None)
    return canonical_json(payload)


def _alias_payload_key(
    obs: dict[str, Any],
    resolved_revises: str | None,
    allow_usd_conversion: bool,
) -> str:
    payload = {
        "sourceId": obs["sourceId"],
        "entityId": obs["entityId"],
        "metricId": obs["metricId"],
        "definitionId": obs["definitionId"],
        "value": (
            convert_usd_value(obs["value"], obs["unit"], "USD")
            if allow_usd_conversion and obs["unit"] in USD_UNIT_POWERS
            else obs["value"]
        ),
        "unit": (
            "USD"
            if allow_usd_conversion and obs["unit"] in USD_UNIT_POWERS
            else obs["unit"]
        ),
        "reportingPeriod": obs["reportingPeriod"],
        "publishedAt": obs["publishedAt"],
        "availableAt": obs["availableAt"],
        "status": obs["status"],
    }
    if "revisionId" in obs:
        payload["revisionId"] = obs["revisionId"]
    if resolved_revises is not None:
        payload["revises"] = resolved_revises
    if "provenance" in obs:
        payload["provenance"] = obs["provenance"]
    return canonical_json(payload)


def prepare_visible_evidence(
    evidence: dict[str, Any],
    cutoff_ns: int,
    allow_usd_conversion: bool,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Filter observations/events by cutoff, verify integrity, and coalesce aliases."""
    visible_obs_raw: list[dict[str, Any]] = []
    for raw_obs in evidence["observations"]:
        pub_ns = parse_instant_ns(raw_obs["publishedAt"])
        avail_ns = parse_instant_ns(raw_obs["availableAt"])
        if pub_ns <= cutoff_ns and avail_ns <= cutoff_ns:
            if avail_ns < pub_ns:
                raise EvidenceIntegrityError(
                    [raw_obs["id"]],
                    f"Observation {raw_obs['id']} has availableAt preceding publishedAt",
                )
            visible_obs_raw.append(_normalize_observation(raw_obs))

    visible_evts_raw: list[dict[str, Any]] = []
    for raw_evt in evidence.get("events", []):
        occ_ns = parse_instant_ns(raw_evt["occurredAt"])
        avail_ns = parse_instant_ns(raw_evt["availableAt"])
        if occ_ns <= cutoff_ns and avail_ns <= cutoff_ns:
            if avail_ns < occ_ns:
                raise EvidenceIntegrityError(
                    [raw_evt["id"]],
                    f"Event {raw_evt['id']} has availableAt preceding occurredAt",
                )
            visible_evts_raw.append(_normalize_event(raw_evt))

    # Deduplicate same-ID records and reject conflicting payloads under a single ID.
    obs_by_id: dict[str, dict[str, Any]] = {}
    obs_key_by_id: dict[str, str] = {}
    for obs in visible_obs_raw:
        oid = obs["id"]
        okey = _same_id_observation_key(obs, allow_usd_conversion)
        if oid in obs_by_id:
            if obs_key_by_id[oid] != okey:
                raise EvidenceIntegrityError(
                    [oid],
                    f"Conflicting observations share ID {oid}",
                )
            continue
        obs_by_id[oid] = obs
        obs_key_by_id[oid] = okey

    evt_by_id: dict[str, dict[str, Any]] = {}
    evt_key_by_id: dict[str, str] = {}
    for evt in visible_evts_raw:
        eid = evt["id"]
        ekey = _same_id_event_key(evt)
        if eid in evt_by_id:
            if evt_key_by_id[eid] != ekey:
                raise EvidenceIntegrityError(
                    [eid],
                    f"Conflicting events share ID {eid}",
                )
            continue
        evt_by_id[eid] = evt
        evt_key_by_id[eid] = ekey

    # Coalesce distinct-ID payload aliases iteratively so parent aliases normalize first.
    active_obs = [
        obs_by_id[oid] for oid in sorted(obs_by_id.keys(), key=utf16_key)
    ]
    alias_map: dict[str, str] = {}
    for _ in range(len(active_obs) + 2):
        groups: dict[str, list[dict[str, Any]]] = {}
        for obs in active_obs:
            parent_ref = obs.get("revises")
            resolved_parent = (
                alias_map.get(parent_ref, parent_ref)
                if parent_ref is not None
                else None
            )
            key = _alias_payload_key(obs, resolved_parent, allow_usd_conversion)
            groups.setdefault(key, []).append(obs)

        changed = False
        new_active: list[dict[str, Any]] = []
        for group in groups.values():
            group.sort(key=lambda item: utf16_key(item["id"]))
            rep = deepcopy(group[0])
            parent_ref = rep.get("revises")
            if parent_ref is not None:
                resolved_parent = alias_map.get(parent_ref, parent_ref)
                if resolved_parent != parent_ref:
                    rep["revises"] = resolved_parent
                    changed = True
            for member in group:
                prev_alias = alias_map.get(member["id"])
                if prev_alias != rep["id"]:
                    alias_map[member["id"]] = rep["id"]
                    changed = True
            new_active.append(rep)

        new_active.sort(key=lambda item: utf16_key(item["id"]))
        if not changed and len(new_active) == len(active_obs):
            active_obs = new_active
            break
        active_obs = new_active

    # Final pass ensuring any remaining revises targets resolve transitively
    for obs in active_obs:
        parent = obs.get("revises")
        if parent is not None:
            seen: set[str] = set()
            while parent in alias_map and alias_map[parent] != parent and parent not in seen:
                seen.add(parent)
                parent = alias_map[parent]
            obs["revises"] = parent

    active_evts = [
        evt_by_id[eid] for eid in sorted(evt_by_id.keys(), key=utf16_key)
    ]
    return active_obs, active_evts

"""Independent Python-side seeded property fuzz subset for reference verification."""

from __future__ import annotations

import json
import random
import unittest
from copy import deepcopy
from fractions import Fraction
from pathlib import Path

from claimlint_ref.canonical import canonical_json, digest_resolution_result
from claimlint_ref.decimal_semantics import compare_decimal, round_decimal, shift_decimal
from claimlint_ref.resolver import resolve
from claimlint_ref.time_semantics import compare_time, normalize_instant

REPO_ROOT = Path(__file__).resolve().parents[3]


def _rational_str(num: int, scale: int) -> str:
    if num == 0:
        return "0"
    sign = "-" if num < 0 else ""
    digits = str(abs(num)).rjust(scale + 1, "0")
    raw = f"{digits[:-scale]}.{digits[-scale:]}" if scale > 0 else digits
    if "." in raw:
        raw = raw.rstrip("0").rstrip(".")
    return f"{sign}{raw}"


class PythonPropertySubsetTests(unittest.TestCase):
    def test_seeded_decimal_properties_match_exact_fraction_arithmetic(self) -> None:
        rng = random.Random(20261128)
        for _ in range(200):
            a_num = rng.randint(-(10**30), 10**30)
            a_scale = rng.randint(0, 30)
            b_num = rng.randint(-(10**30), 10**30)
            b_scale = rng.randint(0, 30)
            a_str = _rational_str(a_num, a_scale)
            b_str = _rational_str(b_num, b_scale)

            fa = Fraction(a_num, 10**a_scale)
            fb = Fraction(b_num, 10**b_scale)
            expected_cmp = -1 if fa < fb else 1 if fa > fb else 0
            self.assertEqual(compare_decimal(a_str, b_str), expected_cmp)

            power = rng.randint(-9, 9)
            shifted_str = shift_decimal(a_str, power)
            f_shifted = fa * (Fraction(10) ** power)
            self.assertEqual(
                compare_decimal(shifted_str, f"{f_shifted.numerator}" if f_shifted.denominator == 1 else _rational_str(f_shifted.numerator * (10**18) // f_shifted.denominator, 18))
                if f_shifted.denominator == 1
                else Fraction(shifted_str),
                0 if f_shifted.denominator == 1 else f_shifted,
            )

            places = rng.randint(0, 12)
            for mode in ("halfEven", "halfUp", "truncate"):
                rounded_str = round_decimal(a_str, places, mode)
                fr = Fraction(rounded_str)
                # Result must lie within 1 quantum of original rational
                quantum = Fraction(1, 10**places)
                self.assertLessEqual(abs(fa - fr), quantum)

    def test_seeded_resolver_determinism_permutation_and_offset_invariance(self) -> None:
        base_spec = json.loads(
            (REPO_ROOT / "examples/hardened-demo.json").read_text(encoding="utf-8")
        )
        rng = random.Random(20261128)
        for idx in range(60):
            spec = deepcopy(base_spec)
            observations = []
            for j in range(rng.randint(0, 4)):
                unit = rng.choice(["USD_billion", "USD_million"])
                val = rng.choice(["30", "31", "31.04", "31.06", "32", "31040", "32000"])
                status = rng.choice(["final", "provisional"])
                obs = {
                    "id": f"py-obs-{idx}-{j}",
                    "sourceId": rng.choice(["issuer", "registry", "archive"]),
                    "entityId": "northstar",
                    "metricId": "cloud-net-sales",
                    "definitionId": "cloud-net-sales-v1",
                    "value": val,
                    "unit": unit,
                    "reportingPeriod": deepcopy(spec["reference"]["reportingPeriod"]),
                    "publishedAt": rng.choice([
                        "2027-01-20T00:00:00Z",
                        "2027-01-20T05:30:00+05:30",
                        "2027-02-02T00:00:00Z",
                    ]),
                    "availableAt": rng.choice([
                        "2027-01-25T00:00:00Z",
                        "2027-02-03T12:00:00Z",
                    ]),
                    "status": status,
                }
                if compare_time(obs["availableAt"], obs["publishedAt"]) < 0:
                    obs["availableAt"] = normalize_instant(obs["publishedAt"])
                observations.append(obs)

            ev_a = {"observations": observations, "events": []}
            shuffled = deepcopy(observations)
            rng.shuffle(shuffled)
            ev_b = {"observations": shuffled, "events": []}
            ctx_a = {"asOf": "2027-02-05T12:00:00Z"}
            ctx_b = {"asOf": "2027-02-05T17:30:00+05:30"}

            ra = resolve(spec, ev_a, ctx_a)
            rb = resolve(spec, ev_b, ctx_b)
            self.assertEqual(digest_resolution_result(ra), digest_resolution_result(rb))
            self.assertEqual(canonical_json(ra), canonical_json(rb))


if __name__ == "__main__":
    unittest.main()

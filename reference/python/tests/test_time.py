"""Unit tests for independent explicit-offset nanosecond temporal semantics."""

from __future__ import annotations

import os
import unittest

from claimlint_ref.time_semantics import (
    compare_time,
    is_schema_valid_instant,
    normalize_instant,
    parse_instant_ns,
)


class TimeSemanticsTests(unittest.TestCase):
    def test_explicit_offsets_and_utc_normalization(self) -> None:
        t1 = "2027-01-20T05:30:00+05:30"
        t2 = "2027-01-20T00:00:00Z"
        t3 = "2027-01-19T19:00:00-05:00"
        self.assertEqual(normalize_instant(t1), t2)
        self.assertEqual(normalize_instant(t3), t2)
        self.assertEqual(compare_time(t1, t2), 0)
        self.assertEqual(compare_time("2027-01-20T00:00:00-00:00", t2), 0)

    def test_nanosecond_precision_cutoffs(self) -> None:
        base = "2027-02-01T00:00:00Z"
        plus_1ns = "2027-02-01T00:00:00.000000001Z"
        minus_1ns = "2027-01-31T23:59:59.999999999Z"
        self.assertEqual(compare_time(base, plus_1ns), -1)
        self.assertEqual(compare_time(base, minus_1ns), 1)
        self.assertEqual(normalize_instant("2027-02-01T00:00:00.500000000Z"), "2027-02-01T00:00:00.5Z")
        self.assertEqual(normalize_instant(plus_1ns), plus_1ns)

    def test_leap_seconds_and_invalid_dates_rejected(self) -> None:
        for bad in (
            "2016-12-31T23:59:60Z",
            "2016-12-31T23:59:60.5Z",
            "2016-12-31T18:59:60-05:00",
            "2016-12-31 23:59:60Z",
            "20161231T235960Z",
            "2027-02-29T00:00:00Z",  # non-leap year
            "2027-04-31T00:00:00Z",
            "2027-01-01T00:00:00",  # missing explicit offset
            "2027-01-01T24:00:00Z",
            "2027-01-01T00:00:00+24:00",
        ):
            self.assertFalse(is_schema_valid_instant(bad), bad)
            if bad != "2027-01-01T00:00:00":
                with self.assertRaises(ValueError, msg=bad):
                    parse_instant_ns(bad)

        # Valid leap year
        self.assertTrue(is_schema_valid_instant("2028-02-29T23:59:59Z"))

    def test_expanded_iso_years_and_temporal_bounds(self) -> None:
        max_inst = "+275760-09-13T00:00:00Z"
        min_inst = "-271821-04-20T00:00:00Z"
        self.assertTrue(is_schema_valid_instant(max_inst))
        self.assertTrue(is_schema_valid_instant(min_inst))
        self.assertEqual(normalize_instant(max_inst), max_inst)
        self.assertEqual(normalize_instant(min_inst), min_inst)
        with self.assertRaises(ValueError):
            parse_instant_ns("+275760-09-13T00:00:01Z")
        with self.assertRaises(ValueError):
            parse_instant_ns("-271821-04-19T23:59:59Z")

    def test_independent_of_tz_env(self) -> None:
        old = os.environ.get("TZ")
        try:
            os.environ["TZ"] = "America/New_York"
            self.assertEqual(
                normalize_instant("2027-07-01T05:30:00+05:30"),
                "2027-07-01T00:00:00Z",
            )
        finally:
            if old is None:
                os.environ.pop("TZ", None)
            else:
                os.environ["TZ"] = old


class TemporalBoundaryClosureTests(unittest.TestCase):
    def test_min_max_bounds_and_one_nanosecond_outside(self) -> None:
        from claimlint_ref.time_semantics import (
            is_schema_valid_instant,
            normalize_instant,
            parse_instant_ns,
        )

        valid_edges = (
            "-271821-04-20T00:00:00Z",
            "-271821-04-20T00:00:00.000000001Z",
            "+275760-09-12T23:59:59.999999999Z",
            "+275760-09-13T00:00:00Z",
        )
        for ts in valid_edges:
            self.assertTrue(is_schema_valid_instant(ts), ts)
            parse_instant_ns(ts)

        self.assertEqual(
            normalize_instant("-271821-04-20T00:00:00.000000000Z"),
            "-271821-04-20T00:00:00Z",
        )

        out_of_bounds = (
            "-271821-04-19T23:59:59.999999999Z",
            "+275760-09-13T00:00:00.000000001Z",
            "-271821-04-20T00:00:00+00:01",
            "+275760-09-13T00:00:00-00:01",
        )
        for ts in out_of_bounds:
            self.assertFalse(is_schema_valid_instant(ts), ts)
            with self.assertRaises(ValueError, msg=ts):
                parse_instant_ns(ts)

    def test_leap_year_century_and_proleptic_boundaries(self) -> None:
        from claimlint_ref.time_semantics import (
            is_schema_valid_instant,
            normalize_instant,
            parse_instant_ns,
        )

        valid_leaps = (
            "2024-02-29T12:00:00Z",
            "2028-02-29T00:00:00Z",
            "2000-02-29T00:00:00Z",
            "2400-02-29T00:00:00Z",
            "0000-02-29T00:00:00Z",
            "-000004-02-29T00:00:00Z",
            "-000400-02-29T00:00:00Z",
        )
        for ts in valid_leaps:
            self.assertTrue(is_schema_valid_instant(ts), ts)
            self.assertEqual(normalize_instant(ts), ts)

        invalid_leaps = (
            "2025-02-29T00:00:00Z",
            "2027-02-29T00:00:00Z",
            "1900-02-29T00:00:00Z",
            "2100-02-29T00:00:00Z",
            "-000001-02-29T00:00:00Z",
            "-000100-02-29T00:00:00Z",
            "-002025-02-29T00:00:00Z",
        )
        for ts in invalid_leaps:
            self.assertFalse(is_schema_valid_instant(ts), ts)
            with self.assertRaises(ValueError, msg=ts):
                parse_instant_ns(ts)

    def test_extreme_offsets_and_utc_date_year_crossings(self) -> None:
        from claimlint_ref.time_semantics import (
            is_schema_valid_instant,
            normalize_instant,
            parse_instant_ns,
        )

        # Maximum schema-valid offsets (+23:59 / -23:59) crossing year & day boundaries
        self.assertTrue(is_schema_valid_instant("2027-01-01T00:00:00+23:59"))
        self.assertEqual(
            normalize_instant("2027-01-01T00:00:00+23:59"),
            "2026-12-31T00:01:00Z",
        )
        self.assertTrue(is_schema_valid_instant("2026-12-31T23:00:00-23:59"))
        self.assertEqual(
            normalize_instant("2026-12-31T23:00:00-23:59"),
            "2027-01-01T22:59:00Z",
        )

        # Extended parser supports full subminute offsets +23:59:59.999999999 while schemas require HH:MM
        self.assertFalse(
            is_schema_valid_instant("2027-01-01T00:00:00+23:59:59.999999999")
        )
        self.assertEqual(
            normalize_instant("2027-01-01T00:00:00+23:59:59.999999999"),
            "2026-12-31T00:00:00.000000001Z",
        )
        self.assertEqual(
            normalize_instant("2026-12-31T01:00:00-23:59:59.999999999"),
            "2027-01-01T00:59:59.999999999Z",
        )

        invalid_offsets = (
            "2027-01-01T00:00:00+24:00",
            "2027-01-01T00:00:00-24:00",
            "2027-01-01T00:00:00+23:60",
            "2027-01-01T00:00:00-00:60",
            "2027-01-01T00:00:00Z+01:00",
        )
        for ts in invalid_offsets:
            self.assertFalse(is_schema_valid_instant(ts), ts)
            with self.assertRaises(ValueError, msg=ts):
                parse_instant_ns(ts)

    def test_fractional_precision_nanosecond_ordering_leap_seconds_and_epochs(self) -> None:
        from claimlint_ref.time_semantics import (
            compare_time,
            is_schema_valid_instant,
            normalize_instant,
            parse_instant_ns,
        )

        for digits in range(1, 10):
            frac = "123456789"[:digits]
            ts = f"2027-01-01T00:00:00.{frac}Z"
            self.assertTrue(is_schema_valid_instant(ts), ts)
            self.assertEqual(normalize_instant(ts), ts)

        self.assertEqual(
            normalize_instant("2027-01-01T00:00:00.123000000Z"),
            "2027-01-01T00:00:00.123Z",
        )
        self.assertEqual(
            normalize_instant("2027-01-01T00:00:00.000000000Z"),
            "2027-01-01T00:00:00Z",
        )

        too_precise = "2027-01-01T00:00:00.1234567890Z"
        self.assertFalse(is_schema_valid_instant(too_precise))
        with self.assertRaises(ValueError):
            parse_instant_ns(too_precise)

        # Nanosecond ordering across distinct explicit UTC offsets
        self.assertEqual(
            compare_time(
                "2027-01-01T05:30:00.000000000+05:30",
                "2027-01-01T00:00:00.000000001Z",
            ),
            -1,
        )
        self.assertEqual(
            compare_time(
                "2027-01-01T00:00:00.000000001Z",
                "2027-01-01T05:30:00.000000000+05:30",
            ),
            1,
        )
        self.assertEqual(
            compare_time(
                "2027-01-01T05:30:00+05:30",
                "2027-01-01T00:00:00.000000000Z",
            ),
            0,
        )

        # :60 leap-second rejection across offset forms
        for ls in (
            "2016-12-31T23:59:60Z",
            "2016-12-31T18:59:60-05:00",
            "2017-01-01T05:29:60+05:30",
            "2016-12-31T23:59:60.5Z",
        ):
            self.assertFalse(is_schema_valid_instant(ls), ls)
            with self.assertRaises(ValueError, msg=ls):
                parse_instant_ns(ls)

        # Pre-epoch and far-future ordering
        self.assertEqual(
            compare_time("-000500-01-01T00:00:00Z", "1969-12-31T23:59:59.999999999Z"),
            -1,
        )
        self.assertEqual(
            compare_time("1969-12-31T23:59:59.999999999Z", "1970-01-01T00:00:00Z"),
            -1,
        )
        self.assertEqual(
            compare_time("2027-01-01T00:00:00Z", "+050000-06-15T12:00:00Z"),
            -1,
        )


if __name__ == "__main__":
    unittest.main()

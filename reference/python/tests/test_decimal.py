"""Unit tests for independent Python decimal semantics."""

from __future__ import annotations

import decimal
import unittest

from claimlint_ref.decimal_semantics import (
    compare_decimal,
    convert_usd_value,
    is_canonical_decimal,
    round_decimal,
    shift_decimal,
)


class DecimalSemanticsTests(unittest.TestCase):
    def test_canonical_syntax_acceptance_and_rejection(self) -> None:
        for valid in ("0", "-1", "31", "0.5", "30.95", "-0.0001", "9" * 128):
            self.assertTrue(is_canonical_decimal(valid), valid)

        for invalid in (
            "",
            "-0",
            "31.0",
            "31.00",
            "+1",
            "01",
            "1e3",
            "1E3",
            ".5",
            "5.",
            " 1",
            "1 ",
            31,
            31.5,
            True,
            False,
            None,
            "1" * 129,
            "\u0661",  # Arabic-Indic digit must be rejected
        ):
            self.assertFalse(is_canonical_decimal(invalid), repr(invalid))

    def test_exact_comparison_and_large_integers(self) -> None:
        self.assertEqual(compare_decimal("31", "31"), 0)
        self.assertEqual(compare_decimal("-1", "0"), -1)
        self.assertEqual(compare_decimal("0.000000000000000001", "0"), 1)
        # Beyond JS Number.MAX_SAFE_INTEGER (2^53 - 1 = 9007199254740991)
        self.assertEqual(
            compare_decimal("9007199254740993", "9007199254740992"), 1
        )
        big_a = "9" * 60 + "." + "0" * 58 + "1"
        big_b = "9" * 60 + "." + "0" * 58 + "2"
        self.assertEqual(compare_decimal(big_a, big_b), -1)

    def test_ambient_decimal_context_cannot_corrupt_precision(self) -> None:
        with decimal.localcontext() as ctx:
            ctx.prec = 2
            ctx.rounding = decimal.ROUND_FLOOR
            a = "123456789012345678901234567890.000001"
            b = "123456789012345678901234567890.000002"
            self.assertEqual(compare_decimal(a, b), -1)
            self.assertEqual(round_decimal("31.05", 1, "halfEven"), "31")
            self.assertEqual(round_decimal("-2.5", 0, "truncate"), "-2")

    def test_rounding_modes_signed_ties(self) -> None:
        # halfEven
        self.assertEqual(round_decimal("31.05", 1, "halfEven"), "31")
        self.assertEqual(round_decimal("31.15", 1, "halfEven"), "31.2")
        self.assertEqual(round_decimal("30.95", 1, "halfEven"), "31")
        self.assertEqual(round_decimal("-2.5", 0, "halfEven"), "-2")
        self.assertEqual(round_decimal("-3.5", 0, "halfEven"), "-4")
        # halfUp (away from zero)
        self.assertEqual(round_decimal("2.5", 0, "halfUp"), "3")
        self.assertEqual(round_decimal("-2.5", 0, "halfUp"), "-3")
        self.assertEqual(round_decimal("-0.05", 1, "halfUp"), "-0.1")
        # truncate (toward zero)
        self.assertEqual(round_decimal("2.9", 0, "truncate"), "2")
        self.assertEqual(round_decimal("-2.9", 0, "truncate"), "-2")
        self.assertEqual(round_decimal("-0.04", 1, "truncate"), "0")
        # High places
        self.assertEqual(
            round_decimal("1." + "0" * 35 + "45", 36, "halfEven"),
            "1." + "0" * 35 + "4",
        )

    def test_scale_shifts_and_usd_conversion(self) -> None:
        self.assertEqual(shift_decimal("31", 9), "31000000000")
        self.assertEqual(shift_decimal("30950", -3), "30.95")
        self.assertEqual(convert_usd_value("30950", "USD_million", "USD_billion"), "30.95")
        self.assertEqual(convert_usd_value("31", "USD_billion", "USD"), "31000000000")
        self.assertEqual(convert_usd_value("1", "USD", "USD_billion"), "0.000000001")
        with self.assertRaises(ValueError):
            convert_usd_value("10", "percent", "USD")


if __name__ == "__main__":
    unittest.main()

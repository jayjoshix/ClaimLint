"""Independent exact base-10 decimal semantics built on Python stdlib `decimal`."""

from __future__ import annotations

import re
from decimal import (
    ROUND_DOWN,
    ROUND_HALF_EVEN,
    ROUND_HALF_UP,
    Context,
    Decimal,
    InvalidOperation,
)

# Isolated high-precision decimal context prevents ambient global context
# precision (Python default 28) from ever truncating 128-character operands.
EXACT_DECIMAL_CTX = Context(
    prec=1000,
    rounding=ROUND_HALF_EVEN,
    Emax=999_999_999,
    Emin=-999_999_999,
)

CANONICAL_DECIMAL_RE = re.compile(
    r"\A-?(?:0|[1-9][0-9]*)(?:\.[0-9]*[1-9])?\Z",
    re.ASCII,
)

USD_UNIT_POWERS: dict[str, int] = {
    "USD": 0,
    "USD_million": 6,
    "USD_billion": 9,
}

_ROUNDING_MODES: dict[str, str] = {
    "halfEven": ROUND_HALF_EVEN,
    "halfUp": ROUND_HALF_UP,
    "truncate": ROUND_DOWN,
}


def is_canonical_decimal(value: object) -> bool:
    """Return True iff `value` is a valid canonical base-10 decimal string."""
    if not isinstance(value, str):
        return False
    if not (1 <= len(value) <= 128):
        return False
    if value == "-0":
        return False
    return CANONICAL_DECIMAL_RE.match(value) is not None


def parse_decimal(value: str) -> Decimal:
    """Parse a canonical decimal string into an exact Python Decimal."""
    if not is_canonical_decimal(value):
        raise ValueError(f"Noncanonical decimal string: {value!r}")
    try:
        return Decimal(value)
    except InvalidOperation as exc:
        raise ValueError(f"Invalid decimal string: {value!r}") from exc


def format_canonical_decimal(value: Decimal) -> str:
    """Render an exact Python Decimal into ClaimLint's canonical string form."""
    if value.is_zero():
        return "0"
    normalized = value.normalize(EXACT_DECIMAL_CTX)
    rendered = format(normalized, "f")
    if "." in rendered:
        rendered = rendered.rstrip("0").rstrip(".")
    if rendered in ("-0", ""):
        return "0"
    return rendered


def compare_decimal(left: str, right: str) -> int:
    """Exact comparison returning -1, 0, or 1 without floating-point coercion."""
    d_left = parse_decimal(left)
    d_right = parse_decimal(right)
    cmp_val = d_left.compare(d_right, context=EXACT_DECIMAL_CTX)
    if cmp_val < 0:
        return -1
    if cmp_val > 0:
        return 1
    return 0


def shift_decimal(value: str, power_of_ten: int) -> str:
    """Multiply `value` by 10**power_of_ten cleanly without losing precision."""
    d = parse_decimal(value)
    shifted = d.scaleb(power_of_ten, context=EXACT_DECIMAL_CTX)
    return format_canonical_decimal(shifted)


def round_decimal(value: str, decimal_places: int, mode: str) -> str:
    """Round a canonical decimal string to `decimal_places` using `mode`."""
    if not isinstance(decimal_places, int) or isinstance(decimal_places, bool):
        raise ValueError("decimal_places must be an integer")
    if not (0 <= decimal_places <= 36):
        raise ValueError("decimal_places must be in [0, 36]")
    if mode not in _ROUNDING_MODES:
        raise ValueError(f"Unsupported rounding mode: {mode!r}")

    d = parse_decimal(value)
    quantum = Decimal((0, (1,), -decimal_places))
    rounded = d.quantize(
        quantum,
        rounding=_ROUNDING_MODES[mode],
        context=EXACT_DECIMAL_CTX,
    )
    return format_canonical_decimal(rounded)


def convert_usd_value(value: str, from_unit: str, to_unit: str) -> str:
    """Convert a decimal between USD, USD_million, and USD_billion."""
    if from_unit not in USD_UNIT_POWERS or to_unit not in USD_UNIT_POWERS:
        raise ValueError(f"Unsupported USD scale conversion: {from_unit} -> {to_unit}")
    power = USD_UNIT_POWERS[from_unit] - USD_UNIT_POWERS[to_unit]
    if power == 0:
        parse_decimal(value)
        return value
    return shift_decimal(value, power)

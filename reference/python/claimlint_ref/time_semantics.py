"""Independent explicit-offset nanosecond ISO-8601 temporal semantics.

Does not rely on machine local timezones or Python datetime's 1..9999 year /
microsecond limits, supporting ClaimLint's full Temporal.Instant range
(-271821-04-20T00:00:00Z .. +275760-09-13T00:00:00Z) at exact nanosecond
precision while rejecting unsupported :60 leap-second encodings.
"""

from __future__ import annotations

import re
from functools import lru_cache

MIN_EPOCH_NS = -8_640_000_000_000 * 1_000_000_000
MAX_EPOCH_NS = 8_640_000_000_000 * 1_000_000_000

# Reject any :60 leap-second token in extended, basic, fractional, offset, or
# space-separated ISO forms before calendar decomposition.
_LEAP_SECOND_RE = re.compile(
    r"[Tt ]\d{2}:?\d{2}:?60(?:[.,]|Z|z|[+-])",
    re.ASCII,
)

# Schema-level explicit offset suffix constraint matching schemas/v1/*.schema.json
SCHEMA_OFFSET_SUFFIX_RE = re.compile(r"(?:Z|[+-]\d{2}:\d{2})\Z", re.ASCII)

# Supported ISO-8601 / RFC-9557 instant forms with explicit numeric offset or Z.
_EXTENDED_INSTANT_RE = re.compile(
    r"\A(?P<year>[+-]\d{6}|\d{4})-(?P<month>\d{2})-(?P<day>\d{2})"
    r"[Tt ](?P<hour>\d{2}):(?P<minute>\d{2})(?::(?P<second>\d{2})(?:[.,](?P<frac>\d+))?)?"
    r"(?P<tz>Z|z|[+-]\d{2}:?\d{2}(?::\d{2}(?:[.,]\d+)?)?|[+-]\d{2})"
    r"(?:\[[^\]]+\])*\Z",
    re.ASCII,
)

_BASIC_INSTANT_RE = re.compile(
    r"\A(?P<year>[+-]\d{6}|\d{4})(?P<month>\d{2})(?P<day>\d{2})"
    r"[Tt ](?P<hour>\d{2})(?P<minute>\d{2})(?:(?P<second>\d{2})(?:[.,](?P<frac>\d+))?)?"
    r"(?P<tz>Z|z|[+-]\d{2}:?\d{2}(?::\d{2}(?:[.,]\d+)?)?|[+-]\d{2})"
    r"(?:\[[^\]]+\])*\Z",
    re.ASCII,
)

_OFFSET_RE = re.compile(
    r"\A(?P<sign>[+-])(?P<oh>\d{2})(?::?(?P<om>\d{2})(?::(?P<os>\d{2})(?:[.,](?P<ofrac>\d+))?)?)?\Z",
    re.ASCII,
)


def _is_leap_year(year: int) -> bool:
    return year % 4 == 0 and (year % 100 != 0 or year % 400 == 0)


def _days_in_month(year: int, month: int) -> int:
    if month in (1, 3, 5, 7, 8, 10, 12):
        return 31
    if month in (4, 6, 9, 11):
        return 30
    if month == 2:
        return 29 if _is_leap_year(year) else 28
    raise ValueError(f"Invalid month: {month}")


def _days_from_civil(year: int, month: int, day: int) -> int:
    """Convert proleptic Gregorian (year, month, day) to days since 1970-01-01."""
    y = year - (1 if month <= 2 else 0)
    era = y // 400
    yoe = y - era * 400
    doy = (153 * (month + (-3 if month > 2 else 9)) + 2) // 5 + day - 1
    doe = yoe * 365 + yoe // 4 - yoe // 100 + doy
    return era * 146097 + doe - 719468


def _civil_from_days(z: int) -> tuple[int, int, int]:
    """Convert days since 1970-01-01 to proleptic Gregorian (year, month, day)."""
    z_shifted = z + 719468
    era = z_shifted // 146097
    doe = z_shifted - era * 146097
    yoe = (doe - doe // 1460 + doe // 36524 - doe // 146096) // 365
    y = yoe + era * 400
    doy = doe - (365 * yoe + yoe // 4 - yoe // 100)
    mp = (5 * doy + 2) // 153
    day = doy - (153 * mp + 2) // 5 + 1
    month = mp + (3 if mp < 10 else -9)
    year = y + (1 if month <= 2 else 0)
    return year, month, day


def _parse_offset_ns(tz: str) -> int:
    if tz in ("Z", "z"):
        return 0
    match = _OFFSET_RE.match(tz)
    if match is None:
        raise ValueError(f"Invalid UTC offset: {tz!r}")
    sign = 1 if match.group("sign") == "+" else -1
    oh = int(match.group("oh"))
    om = int(match.group("om") or "0")
    os_ = int(match.group("os") or "0")
    ofrac = match.group("ofrac") or ""
    if not (0 <= oh <= 23 and 0 <= om <= 59 and 0 <= os_ <= 59):
        raise ValueError(f"Out-of-range UTC offset: {tz!r}")
    if len(ofrac) > 9:
        raise ValueError(f"Sub-nanosecond UTC offset unsupported: {tz!r}")
    ons = int(ofrac.ljust(9, "0")) if ofrac else 0
    return sign * (((oh * 60 + om) * 60 + os_) * 1_000_000_000 + ons)


@lru_cache(maxsize=8192)
def _parse_instant_ns_cached(value: str) -> int:
    if not (1 <= len(value) <= 64):
        raise ValueError(f"Invalid instant string: {value!r}")
    if _LEAP_SECOND_RE.search(value) is not None:
        raise ValueError(f"Leap-second timestamps are unsupported: {value!r}")

    match = _EXTENDED_INSTANT_RE.match(value) or _BASIC_INSTANT_RE.match(value)
    if match is None:
        raise ValueError(f"Invalid ISO-8601 instant: {value!r}")

    year_str = match.group("year")
    if year_str == "-000000":
        raise ValueError("Expanded negative zero year -000000 is invalid")
    year = int(year_str)
    month = int(match.group("month"))
    day = int(match.group("day"))
    hour = int(match.group("hour"))
    minute = int(match.group("minute"))
    second_str = match.group("second")
    second = int(second_str) if second_str is not None else 0
    frac = match.group("frac") or ""

    if not (1 <= month <= 12):
        raise ValueError(f"Invalid month in instant: {value!r}")
    if not (1 <= day <= _days_in_month(year, month)):
        raise ValueError(f"Invalid calendar day in instant: {value!r}")
    if not (0 <= hour <= 23 and 0 <= minute <= 59 and 0 <= second <= 59):
        raise ValueError(f"Invalid clock field in instant: {value!r}")
    if len(frac) > 9:
        raise ValueError(f"Fractional precision beyond 9 digits unsupported: {value!r}")

    ns = int(frac.ljust(9, "0")) if frac else 0
    offset_ns = _parse_offset_ns(match.group("tz"))

    days = _days_from_civil(year, month, day)
    local_sec = days * 86_400 + hour * 3600 + minute * 60 + second
    epoch_ns = local_sec * 1_000_000_000 + ns - offset_ns

    if not (MIN_EPOCH_NS <= epoch_ns <= MAX_EPOCH_NS):
        raise ValueError(f"Instant outside supported Temporal range: {value!r}")
    return epoch_ns


def parse_instant_ns(value: object) -> int:
    """Parse an explicit-offset ISO-8601 instant into exact epoch nanoseconds."""
    if not isinstance(value, str):
        raise ValueError(f"Invalid instant string: {value!r}")
    return _parse_instant_ns_cached(value)


def format_utc_instant(epoch_ns: int) -> str:
    """Format exact epoch nanoseconds to canonical UTC ISO-8601 matching Temporal."""
    if not (MIN_EPOCH_NS <= epoch_ns <= MAX_EPOCH_NS):
        raise ValueError(f"Epoch nanoseconds out of range: {epoch_ns}")
    total_sec, ns = divmod(epoch_ns, 1_000_000_000)
    days, sec_in_day = divmod(total_sec, 86_400)
    hh, rem = divmod(sec_in_day, 3600)
    mm, ss = divmod(rem, 60)
    year, month, day = _civil_from_days(days)
    if 0 <= year <= 9999:
        year_part = f"{year:04d}"
    elif year < 0:
        year_part = f"-{-year:06d}"
    else:
        year_part = f"+{year:06d}"
    frac_part = f".{ns:09d}".rstrip("0") if ns else ""
    return f"{year_part}-{month:02d}-{day:02d}T{hh:02d}:{mm:02d}:{ss:02d}{frac_part}Z"


def normalize_instant(value: object) -> str:
    """Parse and re-serialize an instant string to canonical UTC ISO-8601."""
    return format_utc_instant(parse_instant_ns(value))


def compare_time(left: str, right: str) -> int:
    """Compare two valid explicit-offset instants (-1, 0, or 1)."""
    t_left = parse_instant_ns(left)
    t_right = parse_instant_ns(right)
    if t_left < t_right:
        return -1
    if t_left > t_right:
        return 1
    return 0


def is_schema_valid_instant(value: object) -> bool:
    """Return True iff `value` satisfies both schemas/v1 suffix pattern and instant rules."""
    if not isinstance(value, str) or not (1 <= len(value) <= 64):
        return False
    if SCHEMA_OFFSET_SUFFIX_RE.search(value) is None:
        return False
    try:
        parse_instant_ns(value)
        return True
    except ValueError:
        return False

"""Run independent Python reference unit tests."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))


def main() -> int:
    loader = unittest.TestLoader()
    suite = loader.discover(
        start_dir=str(_HERE / "tests"),
        pattern="test_*.py",
        top_level_dir=str(_HERE),
    )
    runner = unittest.TextTestRunner(verbosity=2)
    result = runner.run(suite)
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    raise SystemExit(main())

"""Unit tests verifying Python reference passes all conformance/v1/ vectors."""

from __future__ import annotations

import unittest

from run_conformance import run_conformance


class ConformanceTests(unittest.TestCase):
    def test_v1_conformance_corpus_passes_completely(self) -> None:
        passed, failed, results = run_conformance()
        self.assertEqual(passed + failed, 29)
        self.assertEqual(
            failed,
            0,
            "\n".join(
                f"{r['id']}: {r['failures']}" for r in results if not r["passed"]
            ),
        )
        self.assertEqual(passed, 29)


if __name__ == "__main__":
    unittest.main()

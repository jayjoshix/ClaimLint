"""Unit tests for the JSON Lines cross-language protocol."""

from __future__ import annotations

import json
import subprocess
import sys
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
PROTOCOL_PATH = REPO_ROOT / "reference/python/claimlint_ref/protocol.py"


class ProtocolTests(unittest.TestCase):
    def test_jsonl_roundtrip_and_determinism(self) -> None:
        hardened = json.loads(
            (REPO_ROOT / "examples/hardened-demo.json").read_text(encoding="utf-8")
        )
        evidence = json.loads(
            (REPO_ROOT / "examples/evidence/exact-strike.json").read_text(encoding="utf-8")
        )
        context = {"asOf": "2027-02-05T12:00:00Z"}

        lines = [
            json.dumps({"spec": hardened, "evidence": evidence, "context": context}),
            json.dumps({"spec": {}, "evidence": {"observations": []}, "context": context}),
        ]
        proc = subprocess.run(
            [sys.executable, str(PROTOCOL_PATH)],
            input="\n".join(lines) + "\n",
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(proc.stderr, "")
        out_lines = [line for line in proc.stdout.splitlines() if line.strip()]
        self.assertEqual(len(out_lines), 2)

        first = json.loads(out_lines[0])
        second = json.loads(out_lines[1])
        self.assertEqual(first["resolution"]["status"], "NO")
        self.assertEqual(first["semantic"]["evidenceUsed"], ["release-v1"])
        self.assertEqual(
            first["digests"]["claimSpec"],
            "75f3ffc4132bdacb086f6e1582492032969180b39efb75d0449e6cd3baf47663",
        )
        self.assertEqual(second["resolution"]["status"], "INVALID_SPEC")
        self.assertIsNone(second["digests"]["claimSpec"])


if __name__ == "__main__":
    unittest.main()

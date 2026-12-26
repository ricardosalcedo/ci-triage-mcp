"""Tests for the AgentMesh ci.triage skill. Run: python -m unittest discover integrations/agentmesh"""

from __future__ import annotations

import json
import os
import stat
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).parent))
import ci_triage  # noqa: E402

DIAGNOSIS = {
    "id": "d1",
    "repo": "example/widgets",
    "runId": 42,
    "category": "test",
    "rootCause": "total() applies the discount twice.",
    "evidence": ["Expected: 90", "Received: 81"],
    "suggestedFix": "Remove the second applyDiscount() call.",
    "confidence": "high",
    "signature": "internal detail",
}


def fake_cli(directory: str, body: str) -> str:
    path = Path(directory) / "ci-triage"
    path.write_text(f"#!{sys.executable}\nimport sys, json\n{body}\n")
    path.chmod(path.stat().st_mode | stat.S_IEXEC)
    return str(path)


class CiTriageSkill(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.env = mock.patch.dict(os.environ, {"CI_TRIAGE_ALLOWED_REPOS": ""})
        self.env.start()
        self.addCleanup(self.env.stop)

    def use(self, body: str) -> None:
        os.environ["CI_TRIAGE_BIN"] = fake_cli(self.tmp.name, body)

    def test_returns_the_diagnosis_without_internal_fields(self):
        self.use(
            "assert sys.argv[1:] == ['example/widgets', '42', '--json'], sys.argv\n"
            "print('→ get_run_failures {}', file=sys.stderr)\n"
            f"print(json.dumps({DIAGNOSIS!r}))"
        )
        with mock.patch.object(ci_triage, "progress") as progress:
            result = ci_triage.ci_triage({"repo": "example/widgets", "run_id": 42})
        self.assertEqual(result["rootCause"], DIAGNOSIS["rootCause"])
        self.assertNotIn("signature", result)
        progress.assert_any_call("reading get_run_failures")

    def test_newest_run_when_no_id(self):
        self.use(f"assert sys.argv[1:] == ['example/widgets', '--json'], sys.argv\nprint(json.dumps({DIAGNOSIS!r}))")
        self.assertEqual(ci_triage.ci_triage({"repo": "example/widgets"})["runId"], 42)

    def test_rejects_bad_input_before_running_anything(self):
        self.use("raise SystemExit('should not run')")
        for bad in [
            "example/widgets",
            {"repo": "../etc"},
            {"repo": "a/b; rm -rf /"},
            {"repo": "a/b", "run_id": "42"},
            {"repo": "a/b", "run_id": -1},
            {"repo": "a/b", "run_id": True},
        ]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                ci_triage.ci_triage(bad)

    def test_allowlist(self):
        self.use(f"print(json.dumps({DIAGNOSIS!r}))")
        os.environ["CI_TRIAGE_ALLOWED_REPOS"] = "example, other/one"
        self.assertEqual(ci_triage.ci_triage({"repo": "Example/widgets"})["id"], "d1")
        self.assertEqual(ci_triage.ci_triage({"repo": "other/one"})["id"], "d1")
        with self.assertRaises(PermissionError):
            ci_triage.ci_triage({"repo": "other/two"})

    def test_reports_the_cli_error(self):
        self.use("print('No failed runs found for example/widgets.', file=sys.stderr)\nsys.exit(1)")
        with self.assertRaisesRegex(RuntimeError, "No failed runs found"):
            ci_triage.ci_triage({"repo": "example/widgets"})

    def test_stops_when_cancelled(self):
        self.use("import time\ntime.sleep(30)")
        with mock.patch.object(ci_triage, "cancelled", return_value=True):
            self.assertEqual(ci_triage.ci_triage({"repo": "example/widgets"}), {"stopped": True})

    def test_unavailable_without_the_cli(self):
        os.environ["CI_TRIAGE_BIN"] = str(Path(self.tmp.name) / "missing")
        self.assertFalse(ci_triage._available())


if __name__ == "__main__":
    unittest.main()

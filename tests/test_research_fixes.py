"""Offline tests for the research-stage review fixes: trace writes never raise, the dossier cap counts
UTF-8 bytes, a spec prompt too long with the dossier runs again without it, fenced JSON is parsed."""

import json
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from harness import guard, pipeline

DOSSIER = {
    "product": "A small recording device",
    "facts": ["Aluminium housing", "Two buttons", "A glass display"],
    "confidence": "high",
    "sources": ["https://example.com/product"],
}
SHOT = {"key_frame": "k", "motion": "m", "sound": "s"}


class Fixes(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        brief = self.tmp / "brief.md"
        brief.write_text("A brief.", encoding="utf-8")
        self.run_ = pipeline.Run(brief, Path(tempfile.mkdtemp(dir=self.tmp)), None)

    def tearDown(self):
        self.run_.pool.shutdown()
        self.run_.judges.shutdown()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_research_trace_save_failure_never_raises(self):
        # must-fix 1: a failed trace save crashed research() before plan() in both modes
        r = self.run_
        r.trace.save = lambda: (_ for _ in ()).throw(PermissionError("locked"))
        r.research_enabled = False
        self.assertIsNone(r.research())
        r.research_enabled = True
        with patch.object(guard, "call", return_value={"output": json.dumps(DOSSIER)}):
            got = r.research()
        self.assertEqual(got["facts"], DOSSIER["facts"])
        self.assertEqual(len(r.trace.data["warnings"]), 2)
        self.assertEqual(
            [s["name"] for s in r.trace.data["steps"]], ["research", "research"]
        )

    def test_dossier_cap_counts_utf8_bytes(self):
        # must-fix 2: 4-byte characters passed a 4000-character cap at about 14 KB
        raw = dict(DOSSIER, facts=["\U0001f600" * 240] * 6)
        self.assertLess(len(json.dumps(raw, ensure_ascii=False)), 4000)
        dossier, _, reason = pipeline.sanitize_dossier(raw)
        self.assertIsNone(dossier)
        self.assertEqual(reason, "dossier exceeds 4000 bytes")
        ok, _, _ = pipeline.sanitize_dossier(DOSSIER)
        self.assertTrue(pipeline.dossier_text(ok).isascii())

    def test_spec_too_long_with_dossier_runs_again_without_it(self):
        # must-fix 2: an optional dossier that pushes spec past the guard limit must not end the run
        prompts = []

        def ask(name, endpoint, model, system, prompt, *a, **k):
            if name.startswith("spec"):
                prompts.append(prompt)
                if "Research dossier" in prompt:
                    raise guard.Refused(
                        f"router prompt is longer than {guard.ROUTER_MAX_BYTES} bytes"
                    )
                return {
                    "ideas": [{"idea": str(i)} for i in range(12)],
                    "taste": "delight",
                }
            if name.startswith("shortlist"):
                return {"keep": [0, 1, 2]}
            if name.startswith("expand"):
                return {"concepts": [{"title": "c", "shots": [dict(SHOT)] * 3}]}
            return {"ranking": [0], "concept": None}

        self.run_.ask = ask
        concept = self.run_.plan(
            {"product": "p", "facts": ["a", "b", "c"], "confidence": "high"}
        )
        self.assertEqual(concept["title"], "c")
        self.assertEqual(len(prompts), 2)
        self.assertIn("Research dossier", prompts[0])
        self.assertNotIn("Research dossier", prompts[1])
        names = [s["name"] for s in self.run_.trace.data["steps"]]
        self.assertIn(
            "spec with the research dossier: failed, spec runs without the dossier",
            names,
        )

    def test_other_refusals_are_not_retried(self):
        def ask(*a, **k):
            raise guard.Refused("the day cap would be passed")

        self.run_.ask = ask
        with self.assertRaises(guard.Refused):
            self.run_.plan(
                {"product": "p", "facts": ["a", "b", "c"], "confidence": "high"}
            )

    def test_fenced_dossier_json_is_parsed(self):
        # should-fix 1: a dossier in a ```json fence was rejected as invalid JSON
        fenced = "Here it is:\n```json\n" + json.dumps(DOSSIER) + "\n```"
        with patch.object(guard, "call", return_value={"output": fenced}):
            got = self.run_.research()
        self.assertEqual(got["facts"], DOSSIER["facts"])
        with patch.object(guard, "call", return_value={"output": 7}):
            self.assertIsNone(self.run_.research())
        self.assertEqual(
            self.run_.trace.data["steps"][-1]["outputs"]["reason"], "invalid JSON"
        )


if __name__ == "__main__":
    unittest.main()

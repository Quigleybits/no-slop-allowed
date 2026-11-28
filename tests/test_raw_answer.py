"""Offline tests: a stage whose answer holds no valid JSON keeps the raw answer in the trace
(the first 2000 characters, control characters removed), so the cause can be seen."""

import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from harness import guard, pipeline


class RawAnswer(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        brief = self.tmp / "brief.md"
        brief.write_text("A brief.", encoding="utf-8")
        self.run_ = pipeline.Run(brief, Path(tempfile.mkdtemp(dir=self.tmp)), None)

    def tearDown(self):
        self.run_.pool.shutdown()
        self.run_.judges.shutdown()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def failed_results(self):
        return [
            s["tool_calls"][0]["result"]
            for s in self.run_.trace.data["steps"]
            if s["name"].endswith("(failed attempt)")
        ]

    def test_json_stage_keeps_the_raw_answer(self):
        answer = "I ran out of room\x07​ before the JSON " + "x" * 3000
        with patch.object(guard, "call", return_value={"output": answer}):
            with self.assertRaises(RuntimeError):
                self.run_.ask(
                    "expand: 3 full concepts",
                    "openrouter/router",
                    "anthropic/claude-opus-5.5",
                    "s",
                    "p",
                )
        results = self.failed_results()
        self.assertEqual(len(results), 3)  # model, retry, fallback
        for r in results:
            self.assertTrue(
                r["raw_answer"].startswith("I ran out of room before the JSON ")
            )
            self.assertEqual(len(r["raw_answer"]), 2000)
            self.assertNotIn("\x07", r["raw_answer"])

    def test_no_raw_answer_when_the_call_itself_failed(self):
        with patch.object(
            guard, "call", side_effect=RuntimeError("fal job failed: HTTP 500")
        ):
            with self.assertRaises(RuntimeError):
                self.run_.ask(
                    "spec", "openrouter/router", "anthropic/claude-opus-5.5", "s", "p"
                )
        self.assertTrue(all("raw_answer" not in r for r in self.failed_results()))

    def test_research_keeps_the_raw_answer_on_invalid_json(self):
        with patch.object(
            guard, "call", return_value={"output": "Sorry,\x00 no dossier today."}
        ):
            self.assertIsNone(self.run_.research())
        out = self.run_.trace.data["steps"][-1]["outputs"]
        self.assertEqual(out["reason"], "invalid JSON")
        self.assertEqual(out["raw_answer"], "Sorry, no dossier today.")

    def test_raw_text_keeps_new_lines(self):
        self.assertEqual(pipeline.raw_text("a\nb\tc\x1b[0m"), "a\nb\tc[0m")
        self.assertEqual(pipeline.raw_text(None), "None")


if __name__ == "__main__":
    unittest.main()

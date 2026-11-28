"""Offline tests: the research answer is read as the last complete JSON object with the dossier keys.
The fixture is a real research answer (01-ep-133, 28 Nov 2026) that restates the schema template and
then thinks aloud, so the first { to the last } is not the dossier."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from harness import guard, pipeline

RAW = (
    Path(__file__).resolve().parent / "fixtures" / "research_raw_ep133.txt"
).read_text(encoding="utf-8")
DOSSIER = {
    "product": "A pocket sampler and drum machine shaped like a calculator",
    "facts": [
        "Pressure-sensitive keys like a calculator keypad",
        "A built-in microphone and speaker grille",
        "A segmented display with pixel icons",
    ],
    "brand_look": ["grey plastic with orange accents"],
    "confidence": "high",
    "sources": ["https://teenage.engineering/products/ep-133"],
}


class ResearchParse(unittest.TestCase):
    def test_real_answer_alone_gives_no_dossier(self):
        # the only complete object is the restated template; the sanitizer refuses its confidence
        obj = pipeline.last_dossier_json(RAW)
        self.assertEqual(obj["confidence"], "high|medium|low")
        dossier, _, reason = pipeline.sanitize_dossier(obj)
        self.assertIsNone(dossier)
        self.assertEqual(reason, "invalid confidence")

    def test_final_object_after_thinking_aloud_is_kept(self):
        text = RAW + "\n\nFinal answer:\n" + json.dumps(DOSSIER)
        self.assertEqual(pipeline.last_dossier_json(text), DOSSIER)
        # with the old first-{-to-last-} parse this text was not valid JSON
        with self.assertRaises(ValueError):
            pipeline.parse_json(text)

    def test_nested_and_trailing_objects_are_ignored(self):
        text = json.dumps(DOSSIER) + '\nNote: {"source": "x"} and a broken { tail'
        self.assertEqual(pipeline.last_dossier_json(text), DOSSIER)
        with self.assertRaises(ValueError):
            pipeline.last_dossier_json('{"facts": []} no product key {')

    def test_research_keeps_the_dossier_from_the_real_answer(self):
        with tempfile.TemporaryDirectory() as d:
            brief = Path(d) / "brief.md"
            brief.write_text("A brief.", encoding="utf-8")
            run = pipeline.Run(brief, Path(d) / "out", None)
            try:
                answer = {"output": RAW + "\n" + json.dumps(DOSSIER)}
                with patch.object(guard, "call", return_value=answer) as call:
                    got = run.research()
                self.assertEqual(call.call_args.args[1]["max_tokens"], 8000)
                self.assertEqual(got["facts"], DOSSIER["facts"])
                self.assertNotIn("sources", got)
            finally:
                run.pool.shutdown()
                run.judges.shutdown()

    def test_research_booking_stays_at_1_20(self):
        args = {
            "model": guard.WEB_SEARCH_MODEL,
            "prompt": "x",
            "max_tokens": 8000,
            "reasoning": True,
            "enable_web_search": True,
            "web_search_options": dict(guard.WEB_SEARCH_OPTIONS),
        }
        self.assertAlmostEqual(guard.PRICES["openrouter/router"](args), 1.20)


if __name__ == "__main__":
    unittest.main()

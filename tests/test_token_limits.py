"""Offline tests: expand may use 16000 output tokens (reasoning included), every other stage stays at
8000, and the guard books its reserve once per started block of 8000 tokens."""

import json
import os
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from harness import guard, pipeline

SHOT = {"key_frame": "k", "motion": "m", "sound": "s"}


class GuardBlocks(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.env = patch.dict(
            os.environ, {"HARNESS_LEDGER": str(self.tmp / "spend.jsonl")}
        )
        self.env.start()
        self.ledger = patch.object(guard, "LEDGER", self.tmp / "spend.jsonl")
        self.ledger.start()

    def tearDown(self):
        self.ledger.stop()
        self.env.stop()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def admit(self, endpoint, **a):
        return guard.admit(endpoint, {"prompt": "x", **a}, "t")

    def test_reserve_per_block_of_8000_tokens(self):
        opus = {"model": "anthropic/claude-opus-5.5"}
        self.assertAlmostEqual(
            self.admit("openrouter/router", max_tokens=8000, **opus), 0.60
        )
        self.assertAlmostEqual(
            self.admit("openrouter/router", max_tokens=8001, **opus), 1.20
        )
        self.assertAlmostEqual(
            self.admit("openrouter/router", max_tokens=16000, **opus), 1.20
        )
        with self.assertRaises(guard.Refused):
            self.admit("openrouter/router", max_tokens=16001, **opus)
        flash = {
            "model": "google/gemini-3.8-flash",
            "image_urls": ["https://v3.fal.media/a.png"],
        }
        self.assertAlmostEqual(
            self.admit("openrouter/router/vision", max_tokens=5200, **flash), 0.20
        )

    def test_reserve_covers_the_worst_case_at_16000_tokens(self):
        # OpenRouter list prices, 28 Nov 2026, per token: the most expensive text model is Opus 5.5
        prices = {
            "anthropic/claude-opus-5.5": (4e-6, 20e-6),
            "openai/gpt-6-sol": (2e-6, 10e-6),
            "google/gemini-3.8-flash": (0.825e-6, 4.125e-6),
            "google/gemini-2.5-flash": (0.3e-6, 2.5e-6),
            "google/gemini-4-neon": (3e-6, 15e-6),
        }
        self.assertEqual(set(prices), guard.TEXT_MODELS)
        for model, (p_in, p_out) in prices.items():
            worst = guard.ROUTER_MAX_BYTES * p_in + guard.ROUTER_MAX_TOKENS * p_out
            booked = self.admit(
                "openrouter/router", model=model, max_tokens=guard.ROUTER_MAX_TOKENS
            )
            self.assertGreaterEqual(booked, worst, model)


class StageLimits(unittest.TestCase):
    def test_only_expand_asks_for_more_than_8000(self):
        tmp = Path(tempfile.mkdtemp())
        brief = tmp / "brief.md"
        brief.write_text("A brief.", encoding="utf-8")
        run = pipeline.Run(brief, Path(tempfile.mkdtemp(dir=tmp)), None)
        seen = {}
        answers = {
            pipeline.SPEC_SYSTEM: {
                "ideas": [{"idea": str(i)} for i in range(12)],
                "taste": "delight",
            },
            pipeline.SHORTLIST_SYSTEM: {"keep": [0, 1, 2]},
            pipeline.EXPAND_SYSTEM: {
                "concepts": [{"title": "c", "shots": [dict(SHOT)] * 3}]
            },
            pipeline.PICK_SYSTEM: {"ranking": [0], "concept": None},
        }

        def call(endpoint, args, run_id, **k):
            stage = next(s for s in answers if args["system_prompt"].startswith(s))
            seen[stage] = args["max_tokens"]
            return {"output": json.dumps(answers[stage])}

        try:
            with patch.object(guard, "call", side_effect=call):
                run.plan()
        finally:
            run.pool.shutdown()
            run.judges.shutdown()
            shutil.rmtree(tmp, ignore_errors=True)
        self.assertEqual(seen.pop(pipeline.EXPAND_SYSTEM), 16000)
        self.assertEqual(len(seen), 3)
        self.assertTrue(all(v <= 8000 for v in seen.values()), seen)


if __name__ == "__main__":
    unittest.main()

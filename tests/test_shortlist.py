"""Offline checks for the parallel shortlist ballots and reserve."""

import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from harness import guard, pipeline

NEON = "google/gemini-4-neon"
SOL = "openai/gpt-6-sol"


class ShortlistTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        brief = root / "brief.md"
        brief.write_text("A film brief.", encoding="utf-8")
        self.enterContext(patch.object(pipeline, "JUDGE", SOL))
        self.run = pipeline.Run(brief, root / "out", None)
        self.addCleanup(self.run.pool.shutdown)
        self.addCleanup(self.run.judges.shutdown)
        self.ideas = [f"idea {n}" for n in range(12)]

    def result(self):
        return self.run.trace.data["steps"][-1]["outputs"]

    def test_both_judges_run_in_parallel_with_the_same_prompts(self):
        ready = threading.Barrier(2)
        prompts = {}

        def ask(name, endpoint, model, system, user, **kwargs):
            prompts[model] = (endpoint, system, user, kwargs)
            ready.wait(2)
            return {"keep": [8, 4, 2] if model == SOL else [4, 7, 8]}

        self.run.ask = ask
        selected = self.run.shortlist("context", self.ideas)
        self.assertEqual(selected, [self.ideas[i] for i in (4, 8, 7)])
        self.assertEqual(prompts[SOL], prompts[NEON])
        self.assertEqual(self.result()["points"], {8: 4, 4: 5, 2: 1, 7: 2})
        self.assertEqual(self.result()["keep"], [4, 8, 7])
        self.assertEqual(len(self.result()["ballots"]), 2)

    def test_equal_scores_keep_sol_order(self):
        self.run.ask = lambda name, endpoint, model, *a, **k: {
            "keep": [2, 5, 7] if model == SOL else [7, 5, 2]
        }
        self.assertEqual(
            self.run.shortlist("context", self.ideas),
            [self.ideas[i] for i in (2, 5, 7)],
        )
        self.assertEqual(self.result()["points"], {2: 4, 5: 4, 7: 4})

    def test_one_failed_or_invalid_ballot_uses_other_alone(self):
        for failed, error in (
            (SOL, RuntimeError("down")),
            (NEON, {"keep": [False, 2, 5]}),
        ):
            with self.subTest(failed=failed):

                def ask(name, endpoint, model, *a, **k):
                    if model != failed:
                        return {"keep": [9, 1, 7]}
                    if isinstance(error, Exception):
                        raise error
                    return error

                self.run.ask = ask
                self.assertEqual(
                    self.run.shortlist("context", self.ideas),
                    [self.ideas[i] for i in (9, 1, 7)],
                )
                self.assertEqual(self.result()["points"], {9: 3, 1: 2, 7: 1})
                ballots = {entry["model"]: entry for entry in self.result()["ballots"]}
                self.assertIsNone(ballots[failed]["keep"])

    def test_both_invalid_ballots_use_first_three_ideas(self):
        self.run.ask = lambda name, endpoint, model, *a, **k: (
            {"keep": [1, 1, 2]} if model == SOL else {"keep": [1, 2, 99]}
        )
        self.assertEqual(self.run.shortlist("context", self.ideas), self.ideas[:3])
        self.assertEqual(self.result()["points"], {})
        self.assertTrue(self.result()["fallback"])

    def test_sol_mode_submits_one_ballot(self):
        self.run.shortlist_judges = "sol"
        self.run.ask = Mock(return_value={"keep": [7, 3, 5]})
        self.assertEqual(
            self.run.shortlist("context", self.ideas),
            [self.ideas[i] for i in (7, 3, 5)],
        )
        self.run.ask.assert_called_once()
        self.assertEqual(self.run.ask.call_args.args[2], SOL)

    def test_neon_admission_covers_maximum_shortlist_cost(self):
        price = guard.PRICES[pipeline.ROUTER](
            {
                "model": NEON,
                "max_tokens": pipeline.STAGE_MAX_TOKENS,
                "reasoning": True,
                "prompt": "x" * guard.ROUTER_MAX_BYTES,
            }
        )
        worst = (
            3 * guard.ROUTER_MAX_BYTES + 15 * pipeline.STAGE_MAX_TOKENS
        ) / 1_000_000
        self.assertEqual(price, 0.60)
        self.assertGreaterEqual(price, worst)

    def test_neon_ballot_has_reasoning_and_no_model_fallback(self):
        with patch.object(
            guard, "call", side_effect=RuntimeError("provider failed")
        ) as call:
            self.assertEqual(self.run.shortlist("context", self.ideas), self.ideas[:3])
        args = [entry.args[1] for entry in call.call_args_list]
        self.assertCountEqual([arg["model"] for arg in args], [SOL, NEON])
        self.assertTrue(all(arg["reasoning"] is True for arg in args))
        self.assertTrue(
            all(arg["max_tokens"] <= pipeline.STAGE_MAX_TOKENS for arg in args)
        )


if __name__ == "__main__":
    unittest.main()

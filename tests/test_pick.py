"""Offline tests for the pick step's ranking fallback and the --budget-min check. Run: python -m unittest discover tests"""

import shutil
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from harness import pipeline  # noqa: E402

SHOT = {"key_frame": "a frame", "motion": "a move", "sound": "a sound"}


def concept(title, expert=None):
    c = {
        "title": title,
        "style_bible": "s",
        "shots": [dict(SHOT), dict(SHOT), dict(SHOT)],
    }
    if expert:
        c["expert"] = expert
    return c


class PickTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.brief = self.tmp / "brief.md"
        self.brief.write_text("A brief.", encoding="utf-8")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def plan(self, pick, expert=None, routed=("graphic-set", "product-cinema")):
        out = Path(
            tempfile.mkdtemp(dir=self.tmp)
        )  # one folder per run: two runs can share a second
        run = pipeline.Run(self.brief, out, None, expert)
        answers = {
            "spec": {
                "ideas": [{"idea": str(i)} for i in range(12)],
                "taste": "delight",
                "experts": list(routed),
            },
            "shortlist": {"keep": [0, 1, 2]},
            "expand": {
                "concepts": [
                    concept("c0", routed[0]),
                    concept("c1", routed[1]),
                    concept("c2", routed[0]),
                ]
            },
            "pick": pick,
        }
        run.ask = lambda name, *a, **k: answers[name.split(" ")[0].rstrip(":")]
        try:
            return run, run.plan()
        finally:
            run.pool.shutdown()
            run.judges.shutdown()

    def test_bad_ranking_ignored_when_the_pick_is_usable(self):
        # must-fix 2: a valid concept with a non-list ranking crashed with --expert off
        for ranking in (1, "1", None, [], ["x"], [True], [7], [-1], [1.0]):
            _, got = self.plan({"ranking": ranking, "concept": concept("sharp")})
            self.assertEqual(got["title"], "sharp", ranking)

    def test_bad_ranking_falls_back_to_the_first_concept(self):
        for ranking in (1, "1", None, [], ["x"], [True], [7], [-1], [2, "x"]):
            _, got = self.plan({"ranking": ranking, "concept": {"shots": []}})
            self.assertEqual(got["title"], "c0", ranking)
        _, got = self.plan({"ranking": [2, 0, 1], "concept": None})
        self.assertEqual(got["title"], "c2")

    def test_expert_fallback_with_bad_ranking(self):
        run, got = self.plan(
            {"ranking": 1, "concept": concept("sharp", "no-such-card")}, expert="auto"
        )
        self.assertEqual(got["title"], "sharp")
        self.assertEqual(
            got["expert"], "graphic-set"
        )  # ranking unusable: first concept's expert
        self.assertEqual(run.trace.data["expert"]["winner"], "graphic-set")
        run, got = self.plan(
            {"ranking": [1, 0, 2], "concept": concept("sharp")}, expert="auto"
        )
        self.assertEqual(got["expert"], "product-cinema")  # the ranked concept's expert
        run, got = self.plan(
            {"ranking": "x", "concept": concept("sharp", "product-cinema")},
            expert="auto",
        )
        self.assertEqual(
            got["expert"], "product-cinema"
        )  # the pick's own expert, ranking not read

    def test_failed_judge_vote_keeps_the_champion(self):
        run = pipeline.Run(self.brief, Path(tempfile.mkdtemp(dir=self.tmp)), None)

        def ask(name, *a, **k):
            if "challenger first" in name:
                raise RuntimeError(
                    "result HTTP 422: Request body exceeds the provider maximum size"
                )
            return {"winner": "B", "reason": "r"}  # champion first: B is the challenger

        run.ask = ask
        try:
            winner, votes, verdict = run.pairwise(
                "p", "e", "s", "x", "champ", "chall", "image"
            )
            self.assertEqual(winner, "champ")
            self.assertEqual(votes, ["chall", None])
            self.assertEqual(verdict, {"winner": "B", "reason": "r"})
            run.ask = lambda *a, **k: (_ for _ in ()).throw(
                pipeline.guard.Refused("cap")
            )
            with self.assertRaises(pipeline.guard.Refused):
                run.pairwise("p", "e", "s", "x", "champ", "chall", "image")
        finally:
            run.pool.shutdown()
            run.judges.shutdown()

    def test_budget_min_must_be_finite_and_positive(self):
        for bad in ("nan", "inf", "-inf", "0", "-1", "x"):
            with self.assertRaises(SystemExit, msg=bad):
                pipeline.main(
                    [str(self.brief), "--out", str(self.tmp / "o"), "--budget-min", bad]
                )
        self.assertEqual(pipeline.budget_minutes("13"), 13.0)


if __name__ == "__main__":
    unittest.main()

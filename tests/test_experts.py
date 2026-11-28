"""Offline tests for the expert cards. Run: python -m unittest discover tests"""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from harness import experts, pipeline  # noqa: E402


class ExpertTest(unittest.TestCase):
    def test_choose_keeps_valid_distinct_names(self):
        self.assertEqual(experts.choose(["nope", "graphic-set", "graphic-set", "surreal-metaphor"]), ["graphic-set", "surreal-metaphor"])
        self.assertEqual(experts.choose(["nope"]), [])
        self.assertEqual(experts.choose("graphic-set"), [])
        self.assertEqual(experts.choose(None), [])

    def test_invalid_expert_flag_refused(self):
        with self.assertRaises(SystemExit):
            pipeline.main(["briefs/01-ep-133.md", "--expert", "no-such-expert"])

    def test_every_card_renders(self):
        for name in experts.EXPERTS:
            self.assertIn(name, experts.render(name))
        self.assertIn("at least one concept", experts.expand_add(["graphic-set", "surreal-metaphor"]))
        self.assertIn('"experts"', experts.spec_add())


if __name__ == "__main__":
    unittest.main()

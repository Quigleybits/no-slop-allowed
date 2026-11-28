"""Offline tests for the spend guard. No network, no real key. Run: python -m unittest discover tests"""

import importlib
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))


class GuardTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        os.environ["HARNESS_LEDGER"] = str(self.tmp / "spend.jsonl")
        os.environ.pop("HARNESS_CAP_USD", None)
        import harness.guard as guard

        self.g = importlib.reload(guard)

    def test_allowlist(self):
        with self.assertRaises(self.g.Refused):
            self.g.admit("fal-ai/kling-video/v3/pro/image-to-video", {}, "t")
        self.assertEqual(self.g.spent(), 0.0)

    def test_veo_price_and_limits(self):
        self.assertAlmostEqual(
            self.g.admit(
                "fal-ai/veo3.1/fast/image-to-video",
                {"duration": "6s", "resolution": "1080p"},
                "t",
            ),
            0.90,
        )
        self.assertAlmostEqual(
            self.g.admit(
                "fal-ai/veo3.1/fast/image-to-video",
                {"duration": "4s", "generate_audio": False},
                "t",
            ),
            0.40,
        )
        for bad in ({"resolution": "4k"}, {"duration": "10s"}):
            with self.assertRaises(self.g.Refused):
                self.g.admit("fal-ai/veo3.1/fast/image-to-video", bad, "t")
        self.assertAlmostEqual(self.g.spent(), 1.30)

    def test_router_needs_max_tokens(self):
        for bad in (
            {},
            {"max_tokens": 0},
            {"max_tokens": 99999},
            {"max_tokens": 100, "enable_web_search": True},
        ):
            with self.assertRaises(self.g.Refused):
                self.g.admit("openrouter/router", bad, "t")
        self.assertAlmostEqual(
            self.g.admit("openrouter/router", {"model": "anthropic/claude-opus-5.5", "max_tokens": 2000}, "t"), 0.60
        )

    def test_nano_banana_limits(self):
        self.assertAlmostEqual(
            self.g.admit(
                "fal-ai/nano-banana-pro", {"num_images": 2, "resolution": "2K"}, "t"
            ),
            0.30,
        )
        for bad in ({"num_images": 9}, {"resolution": "4K"}, {"num_images": True + 4}):
            with self.assertRaises(self.g.Refused):
                self.g.admit("fal-ai/nano-banana-pro", bad, "t")

    def test_cap_refuses_before_booking(self):
        os.environ["HARNESS_CAP_USD"] = "1.0"
        self.g.admit("fal-ai/veo3.1/fast/image-to-video", {"duration": "6s"}, "t")
        with self.assertRaises(self.g.Refused):
            self.g.admit("fal-ai/veo3.1/fast/image-to-video", {"duration": "6s"}, "t")
        self.assertAlmostEqual(self.g.spent(), 0.90)

    def test_cap_env_cannot_raise(self):
        os.environ["HARNESS_CAP_USD"] = "5000"
        self.assertEqual(self.g.cap(), 140.0)
        os.environ["HARNESS_CAP_USD"] = "nonsense"
        self.assertEqual(self.g.cap(), 140.0)

    def test_call_refused_sends_nothing(self):
        sent = []
        self.g._send = lambda *a, **k: sent.append(a)
        with self.assertRaises(self.g.Refused):
            self.g.call("not/allowed", {}, "t")
        with self.assertRaises(self.g.Refused):
            self.g.call("fal-ai/nano-banana-pro", {"prompt": "x", "sync_mode": True}, "t")
        self.assertEqual(sent, [])

    def test_call_sends_frozen_copy(self):
        sent = []
        self.g._send = lambda endpoint, args, timeout: sent.append(args) or {}
        args = {"prompt": "x", "num_images": 1, "resolution": "1K"}
        self.g.call("fal-ai/nano-banana-pro", args, "t")
        args["resolution"] = "4K"
        self.assertEqual(sent[0]["resolution"], "1K")
        self.assertIs(sent[0]["limit_generations"], True)
        self.g.call("fal-ai/nano-banana-pro", {"prompt": "x", "limit_generations": False}, "t")
        self.assertIs(sent[1]["limit_generations"], True)
        with self.assertRaises(self.g.Refused):
            self.g.admit("fal-ai/nano-banana-pro", {"prompt": "x", "limit_generations": False}, "t")

    def test_router_models_chars_and_media(self):
        ok = {"model": "openai/gpt-6-sol", "prompt": "x", "max_tokens": 100}
        self.assertAlmostEqual(self.g.admit("openrouter/router", ok, "t"), 0.60)
        for bad in (
            {**ok, "model": "some/expensive-model"},
            {**ok, "prompt": "x" * 50_000},
            {**ok, "reasoning": "yes"},
            {**ok, "max_tokens": True},
        ):
            with self.assertRaises(self.g.Refused):
                self.g.admit("openrouter/router", bad, "t")
        vid = {"model": "google/gemini-3.8-flash", "prompt": "x", "max_tokens": 100}
        with self.assertRaises(self.g.Refused):
            self.g.admit("openrouter/router/video", {**vid, "model": "openai/gpt-6-sol", "video_urls": ["u"]}, "t")
        with self.assertRaises(self.g.Refused):
            self.g.admit("openrouter/router/video", {**vid, "video_urls": ["a", "b", "c"]}, "t")
        with self.assertRaises(self.g.Refused):
            self.g.admit("openrouter/router/video", {**vid, "video_urls": ["a", "b"]}, "t")
        self.g.register_video("a", 8.0)
        self.g.register_video("b", 21.0)
        self.assertAlmostEqual(self.g.admit("openrouter/router/video", {**vid, "video_urls": ["a", "b"]}, "t"), 0.40)
        with self.assertRaises(self.g.Refused):
            self.g.register_video("c", 3600)

    def test_lock_named_ledger_keeps_bookings(self):
        os.environ["HARNESS_LEDGER"] = str(self.tmp / "spend.lock")
        import harness.guard as guard

        g = importlib.reload(guard)
        with self.assertRaises(g.Refused):
            g.admit("fal-ai/lyria3/pro", {"prompt": "x"}, "t")
        self.assertEqual(g.spent(), 0.0)

    def test_cap_is_exact(self):
        os.environ["HARNESS_CAP_USD"] = "0.0799999995"
        with self.assertRaises(self.g.Refused):
            self.g.admit("fal-ai/lyria3/pro", {"prompt": "x"}, "t")
        os.environ["HARNESS_CAP_USD"] = "0.08"
        self.assertAlmostEqual(self.g.admit("fal-ai/lyria3/pro", {"prompt": "x"}, "t"), 0.08)

    def test_edge_cases_from_review(self):
        os.environ["HARNESS_CAP_USD"] = "0.5599999999999999"
        for _ in range(6):
            self.g.admit("fal-ai/lyria3/pro", {"prompt": "x"}, "t")
        with self.assertRaises(self.g.Refused):
            self.g.admit("fal-ai/lyria3/pro", {"prompt": "x"}, "t")

        self.g._key = "abc123:def456"
        msg = self.g._clean(RuntimeError("401 for Key abc123:def456 and def456"))
        self.assertNotIn("def456", msg)
        self.assertNotIn("abc123", msg)
        self.g._key = None

    def test_third_review_cases(self):
        os.environ["HARNESS_CAP_USD"] = "0.07999999999999999999999999999999999"
        with self.assertRaises(self.g.Refused):
            self.g.admit("fal-ai/lyria3/pro", {"prompt": "x"}, "t")
        os.environ["HARNESS_CAP_USD"] = "0.079999999999999999"
        with self.assertRaises(self.g.Refused):
            self.g.admit("fal-ai/lyria3/pro", {"prompt": "x"}, "t")
        self.g._key = "abc123:def456"
        msg = self.g._clean(RuntimeError("y" * 390 + "abc123:def456"))
        self.assertNotIn("def4", msg)
        self.g._key = None
        for name in ("spend.LOCK", "spend.jsonl.", "spend.jsonl "):
            os.environ["HARNESS_LEDGER"] = str(self.tmp / name)
            import harness.guard as guard

            g = importlib.reload(guard)
            with self.assertRaises(g.Refused):
                g.admit("fal-ai/lyria3/pro", {"prompt": "x"}, "t")

    def test_key_from_env_file_not_environ(self):
        env = self.tmp / "keys.env"
        env.write_text("FAL_KEY_OWN=aaa:bbb\nFAL_KEY=ccc:ddd\n", encoding="utf-8")
        os.environ.pop("FAL_KEY", None)
        os.environ["FAL_ENV_FILE"] = str(env)
        try:
            self.assertEqual(self.g._load_key(), "ccc:ddd")
            self.assertNotIn("FAL_KEY", os.environ)
            env.write_text("FAL_KEY=ccc:ddd\nFAL_KEY=eee:fff\n", encoding="utf-8")
            with self.assertRaises(SystemExit):
                self.g._load_key()
            env.write_text("FAL_KEY=ccc:ddd\r\n", encoding="utf-8")
            self.assertEqual(self.g._load_key(), "ccc:ddd")
            os.environ["FAL_KEY"] = "ccc:d\ndd"
            with self.assertRaises(SystemExit):
                self.g._load_key()
        finally:
            os.environ.pop("FAL_KEY", None)
            os.environ.pop("FAL_ENV_FILE", None)


if __name__ == "__main__":
    unittest.main()

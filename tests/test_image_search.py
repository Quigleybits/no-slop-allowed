"""Offline checks for image search admission, fallback and trace data."""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from harness import guard, media, pipeline

URL = "https://v3.fal.media/mock/image.png"
REFUSAL = (
    "fal job failed: RuntimeError: result HTTP 422: enable_web_search is not supported"
)


class ImageSearchTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        brief = root / "brief.md"
        brief.write_text("A film brief.", encoding="utf-8")
        self.run = pipeline.Run(brief, root / "outputs", None)
        self.addCleanup(self.run.pool.shutdown)
        self.addCleanup(self.run.judges.shutdown)
        self.enterContext(patch.object(guard, "LEDGER", root / "spend.jsonl"))
        self.enterContext(patch.object(guard, "_image_urls", set()))
        self.enterContext(patch.dict("os.environ", {"HARNESS_CAP_USD": "5"}))

    def test_search_fee_is_booked_per_image_on_both_endpoints(self):
        requests = []

        def send(endpoint, args, timeout):
            requests.append((endpoint, args))
            return {"images": [{"url": URL}]}

        with patch.object(guard, "_send", side_effect=send):
            guard.call(guard.IMAGE, {"prompt": "one"}, "test")
            for endpoint, refs in (
                (guard.IMAGE, {}),
                (guard.IMAGE_EDIT, {"image_urls": [URL]}),
            ):
                with self.subTest(endpoint=endpoint):
                    guard.call(
                        endpoint,
                        {
                            "prompt": "a scene",
                            "num_images": 2,
                            "enable_web_search": True,
                            **refs,
                        },
                        "test",
                    )
        self.assertEqual(guard.spent(), 0.81)
        self.assertEqual(
            [args.get("enable_web_search") for _, args in requests], [None, True, True]
        )

    def test_only_literal_true_is_allowed_when_search_is_present(self):
        cases = (False, 1, "true", None, {})
        with patch.object(
            guard, "_send", return_value={"images": [{"url": URL}]}
        ) as send:
            guard.call(guard.IMAGE, {"prompt": "one"}, "test")
            send.reset_mock()
            for endpoint, refs in (
                (guard.IMAGE, {}),
                (guard.IMAGE_EDIT, {"image_urls": [URL]}),
            ):
                for value in cases:
                    with (
                        self.subTest(endpoint=endpoint, value=value),
                        self.assertRaises(guard.Refused),
                    ):
                        guard.call(
                            endpoint,
                            {"prompt": "one", "enable_web_search": value, **refs},
                            "test",
                        )
            send.assert_not_called()
        self.assertEqual(guard.spent(), 0.15)

    def test_flag_refusal_retries_once_with_same_endpoint_and_references(self):
        for reference, endpoint in ((None, guard.IMAGE), (URL, guard.IMAGE_EDIT)):
            with self.subTest(endpoint=endpoint):
                with patch.object(
                    guard,
                    "call",
                    side_effect=[RuntimeError(REFUSAL), {"images": [{"url": URL}]}],
                ) as call:
                    self.assertEqual(
                        self.run.frame_candidates(
                            "candidate", "scene", "look", 1, reference
                        ),
                        ([URL], bool(reference)),
                    )
                self.assertEqual(call.call_count, 2)
                first, second = (entry.args for entry in call.call_args_list)
                self.assertEqual(first[0], endpoint)
                self.assertEqual(second[0], endpoint)
                self.assertIs(first[1]["enable_web_search"], True)
                self.assertEqual(
                    second[1],
                    {k: v for k, v in first[1].items() if k != "enable_web_search"},
                )
        names = [step["name"] for step in self.run.trace.data["steps"]]
        self.assertEqual(sum("retry without web search" in name for name in names), 2)

    def test_generic_failure_is_not_retried_with_the_flag_removed(self):
        with patch.object(
            guard, "call", side_effect=RuntimeError("result HTTP 422: content policy")
        ) as call:
            with self.assertRaises(RuntimeError):
                self.run.frame_candidates("candidate", "scene", "look", 1, None)
            call.assert_called_once()

    def test_grounding_trace_is_capped_and_end_card_omits_search(self):
        result = {
            "images": [{"url": URL}],
            "grounding_metadata": [
                {
                    "search_queries": ["product"],
                    "web": {"uri": "https://example.com/product"},
                },
                {"extra": "x" * 3000},
            ],
        }
        with (
            patch.object(guard, "call", return_value=result) as call,
            patch.object(media, "download"),
        ):
            self.run.frame_candidates("candidate", "scene", "look", 1, None)
            self.run.end_card({})
        self.assertNotIn("enable_web_search", call.call_args.args[1])
        self.assertEqual(len(result["grounding_metadata"]), 2)
        for step in self.run.trace.data["steps"]:
            shown = step["tool_calls"][0]["result"]["grounding_metadata"]
            self.assertIsInstance(shown, str)
            self.assertLessEqual(len(shown), 2000)
            self.assertIn("https://example.com/product", shown)


if __name__ == "__main__":
    unittest.main()

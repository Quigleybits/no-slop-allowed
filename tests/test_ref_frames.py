"""Offline tests for the image-edit guard and reference-frame fallbacks."""

import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from harness import guard, media, pipeline

IMAGE = "fal-ai/nano-banana-pro"
EDIT = "fal-ai/nano-banana-pro/edit"
FIRST = "https://v3.fal.media/files/mock/first.png"
SECOND = "https://v3.fal.media/files/mock/second.png"
THIRD = "https://v3.fal.media/files/mock/third.png"


class ReferenceGuardTests(unittest.TestCase):
    def setUp(self):
        tmp = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.object(guard, "LEDGER", Path(tmp) / "spend.jsonl"))
        self.enterContext(patch.object(guard, "_image_urls", set(), create=True))
        self.enterContext(patch.dict("os.environ", {"HARNESS_CAP_USD": "5"}))

    def test_registered_image_results_can_be_used_as_references(self):
        requests = []

        def send(endpoint, args, timeout):
            requests.append((endpoint, args))
            urls = [FIRST, SECOND] if endpoint == IMAGE else [THIRD]
            return {"images": [{"url": url} for url in urls]}

        with patch.object(guard, "_send", side_effect=send):
            guard.call(IMAGE, {"prompt": "first", "num_images": 2}, "run")
            guard.call(
                EDIT,
                {"prompt": "new shot", "num_images": 2, "image_urls": [FIRST, SECOND]},
                "run",
            )
            guard.call(EDIT, {"prompt": "next", "image_urls": [THIRD]}, "run")
        self.assertEqual(guard.spent(), 0.75)
        self.assertEqual([endpoint for endpoint, _ in requests], [IMAGE, EDIT, EDIT])
        self.assertTrue(all(args["limit_generations"] is True for _, args in requests))

    def test_rejects_unregistered_urls_wrong_length_and_wrong_model(self):
        with patch.object(
            guard, "_send", return_value={"images": [{"url": FIRST}]}
        ) as send:
            guard.call(IMAGE, {"prompt": "first"}, "run")
            send.reset_mock()
            cases = (
                (EDIT, {"image_urls": [SECOND]}),
                (EDIT, {"image_urls": [FIRST, FIRST, FIRST]}),
                (EDIT, {"image_urls": FIRST}),
                (EDIT, {"image_urls": [[]]}),
                (EDIT, {}),
                (EDIT, {"image_urls": [FIRST], "model": "another-model"}),
                (EDIT, {"image_urls": [FIRST], "resolution": "4K"}),
                (IMAGE, {"image_urls": [FIRST]}),
                ("fal-ai/another-model/edit", {"image_urls": [FIRST]}),
            )
            for endpoint, args in cases:
                with (
                    self.subTest(endpoint=endpoint, args=args),
                    self.assertRaises(guard.Refused),
                ):
                    guard.call(endpoint, {"prompt": "shot", **args}, "run")
            send.assert_not_called()
            self.assertEqual(guard.spent(), 0.15)

    def test_non_image_results_do_not_register_references(self):
        with patch.object(
            guard, "_send", return_value={"images": [{"url": SECOND}]}
        ) as send:
            guard.call(
                pipeline.ROUTER, {"model": pipeline.EYE, "max_tokens": 200}, "run"
            )
            send.reset_mock()
            with self.assertRaises(guard.Refused):
                guard.call(EDIT, {"prompt": "shot", "image_urls": [SECOND]}, "run")
            send.assert_not_called()


class ReferenceFrameTests(unittest.TestCase):
    def setUp(self):
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        brief = tmp / "brief.md"
        brief.write_text("A film brief.", encoding="utf-8")
        self.run = pipeline.Run(brief, tmp / "out", None)
        self.addCleanup(self.run.pool.shutdown)
        self.addCleanup(self.run.judges.shutdown)
        self.run.pairwise = Mock(side_effect=lambda *args: (args[4], [], {}))

    def test_edit_refusal_or_bad_result_falls_back_to_text_candidates(self):
        for bad in (guard.Refused("refused"), {"images": [{"url": FIRST}]}, []):
            with self.subTest(result=bad):
                text = {"images": [{"url": SECOND}, {"url": THIRD}]}
                self.run.media_call = Mock(side_effect=[bad, text])
                self.run.note = Mock()
                with patch.object(media, "download"):
                    winner = self.run.frame(
                        1,
                        {"key_frame": "wide shot"},
                        "warm palette",
                        reference_url=FIRST,
                    )
                self.assertEqual(winner, SECOND)
                requests = self.run.media_call.call_args_list
                self.assertEqual([args.args[1] for args in requests], [EDIT, IMAGE])
                self.assertEqual(requests[0].args[2]["image_urls"], [FIRST])
                self.assertNotIn("image_urls", requests[1].args[2])
                self.assertTrue(
                    any(
                        "fallback" in args.args[0]
                        for args in self.run.note.call_args_list
                    )
                )

    def test_later_shots_run_in_parallel_with_the_first_winning_url(self):
        self.run.ref_frames = True
        first_done = threading.Event()
        later = threading.Barrier(2)

        def frame(index, shot, style, reference_url=None):
            if index == 0:
                self.assertIsNone(reference_url)
                first_done.set()
                return FIRST
            self.assertTrue(first_done.is_set())
            self.assertEqual(reference_url, FIRST)
            later.wait(timeout=2)
            return (FIRST, SECOND, THIRD)[index]

        self.run.frame = frame
        self.assertEqual(
            self.run.key_frames([{}, {}, {}], "same style"), [FIRST, SECOND, THIRD]
        )
        self.assertEqual(self.run.trace.data["ref_frames"], {"reference_url": FIRST})

    def test_selected_edit_download_failure_retries_with_text(self):
        self.run.media_call = Mock(
            side_effect=[
                {"images": [{"url": FIRST}, {"url": SECOND}]},
                {"images": [{"url": THIRD}]},
            ]
        )
        with patch.object(
            media, "download", side_effect=[OSError("unavailable"), None]
        ):
            winner = self.run.frame(
                2, {"key_frame": "close-up"}, "soft light", reference_url=FIRST
            )
        self.assertEqual(winner, THIRD)
        self.assertEqual(
            [args.args[1] for args in self.run.media_call.call_args_list], [EDIT, IMAGE]
        )

    def test_non_png_edit_body_retries_with_text(self):
        self.run.media_call = Mock(
            side_effect=[
                {"images": [{"url": FIRST}, {"url": SECOND}]},
                {"images": [{"url": THIRD}]},
            ]
        )

        def download(url, dest):
            dest.write_bytes(
                b"<html>Not an image</html>" if url == FIRST else b"fallback"
            )
            return dest

        with patch.object(media, "download", side_effect=download):
            winner = self.run.frame(
                2, {"key_frame": "close-up"}, "soft light", reference_url=FIRST
            )
        self.assertEqual(winner, THIRD)
        self.assertEqual((self.run.dir / "shot3_key.png").read_bytes(), b"fallback")
        failures = [
            step
            for step in self.run.trace.data["steps"]
            if "edit fallback" in step["name"]
        ]
        self.assertEqual(len(failures), 1)
        self.assertIn("did not contain PNG", failures[0]["outputs"]["reason"])


if __name__ == "__main__":
    unittest.main()

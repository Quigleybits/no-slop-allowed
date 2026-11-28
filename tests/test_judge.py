"""Offline tests for the judges: ballots, failure logging, frame-judge refusals and the video proxies.
Run: python -m unittest discover tests (the proxy tests need ffmpeg on PATH)"""

import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from harness import guard, media, pipeline  # noqa: E402


class JudgeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        brief = self.tmp / "brief.md"
        brief.write_text("A brief.", encoding="utf-8")
        self.run_ = pipeline.Run(brief, Path(tempfile.mkdtemp(dir=self.tmp)), None)

    def tearDown(self):
        self.run_.pool.shutdown()
        self.run_.judges.shutdown()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_ballot(self):
        for good, want in (("A", "A"), (" b ", "B"), ("B.", "B"), ("a", "A")):
            self.assertEqual(pipeline.side(good), want)
        for bad in (None, "", "AB", "Bx", "image A", 1, ["A"]):
            self.assertIsNone(pipeline.side(bad), bad)

    def test_missing_winner_is_no_vote(self):
        # must-fix 3: a missing winner used to count as A, so {} in the swapped order voted for the challenger
        def ask(name, *a, **k):
            return (
                {"winner": "B"} if "champion first" in name else {"good_enough": True}
            )

        self.run_.ask = ask
        winner, votes, verdict = self.run_.pairwise(
            "p", "e", "s", "x", "champ", "chall", "image"
        )
        self.assertEqual(winner, "champ")
        self.assertEqual(votes, ["chall", None])
        self.assertEqual(verdict, {"winner": "B"})  # the verdict with a valid vote

    def test_failure_note_survives_a_failed_save(self):
        # must-fix 4: logging an optional failure must not raise when the trace cannot be saved
        real = self.run_.trace.save
        self.run_.trace.save = lambda: (_ for _ in ()).throw(PermissionError("locked"))
        self.run_.failed("shot 1: review take 1", RuntimeError("422"), "take 1 stays")
        self.run_.skip("shot 1: clip review and redo", "time budget")
        self.run_.trace.save = real
        self.run_.trace.save()
        data = self.run_.trace.data
        names = [s["name"] for s in data["steps"]]
        self.assertIn("shot 1: review take 1: failed, take 1 stays", names)
        self.assertIn("skipped: shot 1: clip review and redo", names)
        self.assertEqual(len(data["warnings"]), 2)

    def test_frame_judge_refusal_keeps_candidate_a(self):
        # must-fix 5: a guard refusal in the frame judge escaped frame() with two usable images
        r = self.run_
        r.media_call = lambda *a, **k: {
            "images": [
                {"url": "https://v3.fal.media/a.png"},
                {"url": "https://v3.fal.media/b.png"},
            ]
        }
        r.ask = lambda *a, **k: (_ for _ in ()).throw(guard.Refused("prompt too large"))
        saved = media.download
        media.download = lambda url, dest: dest
        try:
            got = r.frame(0, {"key_frame": "k", "motion": "m"}, "style")
        finally:
            media.download = saved
        self.assertEqual(got, "https://v3.fal.media/a.png")
        self.assertIn(
            "shot 1: key frame A vs B: failed, candidate A stays",
            [s["name"] for s in r.trace.data["steps"]],
        )

    def test_take_2_render_failure_keeps_take_1(self):
        # should-fix 1: a failed take 2 (render or download) after a review lost the usable take 1
        r = self.run_
        take1 = self.tmp / "shot1_take1.mp4"

        def take(i, n, motion, key_url):
            if n == 2:
                raise RuntimeError("fal job failed: render error")
            return (
                ("https://v3.fal.media/t1.mp4", take1)
                if self.take1_ok
                else (None, None)
            )

        r.take = take
        r.judge_copy = lambda path: "u1"
        r.ask = lambda *a, **k: {"good_enough": False, "fix": "steadier camera"}
        shot = {"motion": "m", "sound": "s"}
        self.take1_ok = True
        self.assertEqual(r.clip(0, shot, "key", "style"), take1)
        self.assertIn(
            "shot 1: video take 2: failed, take 1 stays",
            [s["name"] for s in r.trace.data["steps"]],
        )
        self.take1_ok = False
        self.assertIsNone(r.clip(0, shot, "key", "style"))
        self.assertIn(
            "shot 1: no usable key frame, shot dropped",
            [s["name"] for s in r.trace.data["steps"]],
        )

    def test_planning_failure_publishes_existing_baseline(self):
        run = self.run_
        run.research = lambda: None

        def baseline():
            path = run.dir / "baseline.mp4"
            path.write_bytes(b"baseline fixture")
            return "unused baseline URL"

        def plan(_):
            raise RuntimeError("synthetic planning failure")

        run.baseline = baseline
        run.plan = plan
        self.assertEqual(run.go(), run.final)
        self.assertEqual(run.final.read_bytes(), b"baseline fixture")
        self.assertEqual(run.trace.data["final_fallback"]["source"], "baseline.mp4")
        self.assertTrue(run.trace.data["finished_at"])

    def test_video_pair_over_the_byte_budget_is_refused(self):
        r = self.run_
        r.judge_bytes = {"u1": 7_000_000, "u2": 6_000_000, "u3": 1_000}
        r.ask = lambda name, *a, **k: {
            "winner": "B" if "champion first" in name else "A"
        }
        with self.assertRaises(RuntimeError):
            r.pairwise("p", "e", "s", "x", "u1", "u2", "video")
        with self.assertRaises(RuntimeError):
            r.pairwise("p", "e", "s", "x", "u3", "not-a-proxy", "video")
        winner, _, _ = r.pairwise("p", "e", "s", "x", "u1", "u3", "video")
        self.assertEqual(winner, "u3")


@unittest.skipUnless(shutil.which("ffmpeg"), "needs ffmpeg")
class ProxyTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        # a 6 s 1080p clip with a 3 MB comment in its metadata
        meta = self.tmp / "meta.txt"
        meta.write_text(
            ";FFMETADATA1\ncomment=" + "x" * 3_000_000 + "\n", encoding="utf-8"
        )
        self.src = self.tmp / "src.mp4"
        subprocess.run(
            [
                "ffmpeg",
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=1920x1080:rate=24:duration=6",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=6",
                "-i",
                str(meta),
                "-map",
                "0:v",
                "-map",
                "1:a",
                "-map_metadata",
                "2",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-c:a",
                "aac",
                "-shortest",
                str(self.src),
            ],
            check=True,
            stdin=subprocess.DEVNULL,
        )

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_proxy_drops_metadata(self):
        # must-fix 1: inherited metadata made a 640x360 proxy far bigger than its bitrate
        self.assertGreater(self.src.stat().st_size, 3_000_000)
        out = media.proxy(self.src, self.tmp / "src_judge.mp4")
        self.assertLess(out.stat().st_size, 1_000_000)
        self.assertTrue(media.has_audio(out))

    def test_judge_copy_registers_the_proxy_length_and_checks_bytes(self):
        # must-fix 2: the proxy's own probed length is registered, not the source's
        brief = self.tmp / "brief.md"
        brief.write_text("A brief.", encoding="utf-8")
        r = pipeline.Run(brief, Path(tempfile.mkdtemp(dir=self.tmp)), None)
        got = {}
        saved = guard.upload, guard.register_video, media.PROXY_MAX_BYTES
        guard.upload = lambda path: "https://v3.fal.media/x/" + Path(path).name
        guard.register_video = lambda url, secs: got.update({url: secs})
        try:
            url = r.judge_copy(self.src)
            proxy = self.tmp / "src_judge.mp4"
            self.assertEqual(got[url], media.duration(proxy))
            self.assertEqual(r.judge_bytes[url], proxy.stat().st_size)
            media.PROXY_MAX_BYTES = 1_000
            with self.assertRaises(RuntimeError):
                r.judge_copy(self.src)
        finally:
            guard.upload, guard.register_video, media.PROXY_MAX_BYTES = saved
            r.pool.shutdown()
            r.judges.shutdown()


if __name__ == "__main__":
    unittest.main()

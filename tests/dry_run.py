"""Offline dry run of the whole pipeline: fake model answers, local test media, real ffmpeg.

Every call still goes through guard.admit (on a temporary ledger), so this also proves that the
guard accepts every argument set the pipeline sends. No network, no key.
Run: python tests/dry_run.py <fixtures dir> <output dir> [pipeline flags]
"""

import json
import os
import shutil
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
os.environ["HARNESS_LEDGER"] = str(Path(tempfile.mkdtemp()) / "spend.jsonl")

from harness import guard, media, pipeline  # noqa: E402

FIX = Path(sys.argv[1])
OUT = Path(sys.argv[2])
SHOT = {"key_frame": "a frame", "motion": "a move", "sound": "a sound"}
CONCEPT = {
    "title": "T",
    "device": "d",
    "logline": "l",
    "why_novel": "n",
    "style_bible": "s",
    "shots": [SHOT, SHOT, SHOT],
    "music": "m",
    "end_line": "Six words at most here",
    "brand": "Brand",
}
calls = []


def fake_router(system):
    if system.startswith(pipeline.SPEC_SYSTEM):
        return {
            "audience": "a",
            "objective": "o",
            "truths": ["t"],
            "must_haves": [],
            "banned_cliches": [],
            "taste": "delight",
            "taste_reason": "r",
            "ideas": [{"device": "d", "idea": f"i{n}"} for n in range(12)],
            "experts": ["nope", "graphic-set", "surreal-metaphor"],
            "experts_reason": "r",
        }
    if system.startswith(pipeline.SHORTLIST_SYSTEM):
        return {"keep": [1, 5, 9], "why": ["a", "b", "c"]}
    if system.startswith(pipeline.EXPAND_SYSTEM):
        return {"concepts": [{**CONCEPT, "expert": "graphic-set"}, {**CONCEPT, "expert": "surreal-metaphor"}, CONCEPT]}
    if system.startswith(pipeline.PICK_SYSTEM):
        return {"ranking": [2, 0, 1], "reason": "r", "concept": CONCEPT}
    if system.startswith(pipeline.FRAME_PAIR):
        return {
            "winner": "B",
            "reason": "r",
            "good_enough": False,
            "weakest_element": "light",
            "fix": "better light",
        }
    if system.startswith(pipeline.CLIP_REVIEW):
        return {"good_enough": False, "weakest_element": "morph", "fix": "slower move"}
    if system.startswith(pipeline.CLIP_PAIR):
        return {"winner": "A", "reason": "r"}
    if system.startswith(pipeline.FINAL_PAIR):
        return {
            "winner": "B",
            "novelty_winner": "B",
            "quality_winner": "B",
            "reason": "r",
        }
    raise AssertionError("unknown system prompt")


def fake_send(endpoint, args, timeout):
    calls.append(endpoint)
    if endpoint.startswith("openrouter/"):
        return {
            "output": "Here you go:\n"
            + json.dumps(fake_router(args.get("system_prompt"))),
            "usage": {},
        }
    if endpoint == "fal-ai/nano-banana-pro":
        return {
            "images": [
                {"url": f"https://v3.fal.media/files/x/img{n}.png"}
                for n in range(args.get("num_images", 1))
            ]
        }
    if endpoint == "fal-ai/veo3.1/fast/image-to-video":
        return {
            "video": {"url": f"https://v3.fal.media/files/x/clip{len(calls) % 2}.mp4"}
        }
    if endpoint == "fal-ai/veo3.1/fast":
        return {"video": {"url": "https://v3.fal.media/files/x/clip0.mp4"}}
    if endpoint == "fal-ai/lyria3/pro":
        return {"audio": {"url": "https://v3.fal.media/files/x/music.wav"}}
    raise AssertionError(endpoint)


real_download = media.download


def fake_download(url, dest):
    name = url.rsplit("/", 1)[-1]
    src = {
        "clip0.mp4": "clip.mp4",
        "clip1.mp4": "clip_silent.mp4",
        "music.wav": "music.wav",
    }.get(name, "img.png")
    shutil.copyfile(FIX / src, dest)
    return dest


guard._send = fake_send
guard.upload = lambda path: "https://v3.fal.media/files/x/final.mp4"
media.download = fake_download

# the real download check must refuse other hosts
for bad in (
    "http://v3.fal.media/x",
    "https://evil.example/x",
    "https://fal.media.evil.example/x",
):
    try:
        real_download(bad, OUT / "never")
        raise SystemExit(f"download accepted {bad}")
    except ValueError:
        pass

OUT.mkdir(parents=True, exist_ok=True)
code = pipeline.main(["briefs/01-ep-133.md", "--out", str(OUT), *sys.argv[3:]])  # extra args pass through, e.g. --expert auto
print("calls:", {e: calls.count(e) for e in sorted(set(calls))})
print("booked (max):", round(guard.spent(), 2))
sys.exit(code)

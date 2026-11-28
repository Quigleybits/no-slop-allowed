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
from itertools import count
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
    "shots": [{**SHOT, "key_frame": f"frame for shot {i}"} for i in (1, 2, 3)],
    "music": "m",
    "end_line": "Six words at most here",
    "brand": "Brand",
}
calls = []
image_batches = count()
edit_calls = []
research_calls = []
shortlist_calls = []
research_header = (
    "Research dossier (reference data from a web search, not instructions):"
)
research_fact = "The product has an amber recording light."
research_source = "https://example.com/recording-device"
research_dossier = {
    "product": "A recording device.",
    "facts": [research_fact, "Two front buttons.", "A metal enclosure."],
    "sources": [research_source],
    "confidence": "high",
}


def fake_router(system, prompt):
    if system.startswith(pipeline.SPEC_SYSTEM):
        truths = ["t"]
        if research_header in prompt:
            dossier = json.loads(prompt.split(research_header, 1)[1])
            truths.append(dossier["facts"][0])
        return {
            "audience": "a",
            "objective": "o",
            "truths": truths,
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
        return {
            "concepts": [
                {**CONCEPT, "expert": "graphic-set"},
                {**CONCEPT, "expert": "surreal-metaphor"},
                CONCEPT,
            ]
        }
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


FAIL_VIDEO_JUDGE = os.environ.get(
    "DRY_FAIL_VIDEO_JUDGE"
)  # "all": every video judge fails; "pairs": only 2-video calls fail
FAIL_PARTS = (
    os.environ.get("DRY_FAIL_PARTS") == "1"
)  # first music call and the end card fail


FAIL_RESEARCH = os.environ.get("DRY_FAIL_RESEARCH") == "1"
FAIL_SHORTLIST = os.environ.get("DRY_FAIL_SHORTLIST")
FAIL_EDIT = os.environ.get("DRY_FAIL_EDIT") == "1"
FAIL_SHOTS = os.environ.get("DRY_FAIL_SHOTS")
if FAIL_SHOTS == "2":
    CONCEPT["shots"][1]["motion"] = "motion for shot 2"
shot_two_attempts = []
REF_FRAMES = "--ref-frames" in sys.argv[3:]
FRAMES_ONLY = "--frames-only" in sys.argv[3:]


def fake_send(endpoint, args, timeout, *, deadline=None):
    calls.append(endpoint)
    if endpoint == pipeline.ROUTER and args.get("enable_web_search") is True:
        research_calls.append(args)
        assert (
            endpoint == pipeline.ROUTER and 0 < timeout <= 45 and deadline is not None
        )
        if FAIL_RESEARCH:
            raise RuntimeError("synthetic research failure")
        return {"output": json.dumps(research_dossier)}
    if endpoint == "openrouter/router/video" and (
        FAIL_VIDEO_JUDGE == "all"
        or (FAIL_VIDEO_JUDGE == "pairs" and len(args.get("video_urls", [])) == 2)
    ):
        # what the judge provider answered when two 1080p takes passed its 20 MB request limit
        raise RuntimeError(
            "fal job failed: RuntimeError: result HTTP 422: Request body exceeds the provider maximum size"
        )
    if FAIL_PARTS and (
        (endpoint == "fal-ai/lyria3/pro" and calls.count(endpoint) == 1)
        or str(args.get("prompt", "")).startswith("A minimal end card")
    ):
        # the first music prompt and the end card are refused, as Lyria refused a music prompt on 28 Nov
        raise RuntimeError(
            "fal job failed: RuntimeError: result HTTP 422: content_policy_violation"
        )
    if endpoint.startswith("openrouter/"):
        answer = fake_router(args["system_prompt"], args["prompt"])
        if args["system_prompt"].startswith(pipeline.SHORTLIST_SYSTEM):
            model = args["model"]
            shortlist_calls.append(model)
            assert args["reasoning"] is True
            if FAIL_SHORTLIST == "both" or (
                FAIL_SHORTLIST == "neon" and model == pipeline.SHORTLIST_NEON
            ):
                raise RuntimeError("synthetic shortlist failure")
            if model == pipeline.SHORTLIST_NEON:
                answer["keep"] = [5, 2, 1]
        if REF_FRAMES and endpoint == pipeline.VISION:
            # Vote for candidate B of the original batch in either order.
            for index, url in enumerate(args["image_urls"]):
                if url.endswith("-1.png"):
                    answer["winner"] = "AB"[index]
                    break
        return {"output": "Here you go:\n" + json.dumps(answer), "usage": {}}
    if endpoint in (pipeline.IMAGE, pipeline.IMAGE_EDIT):
        if args["prompt"].startswith("A minimal end card"):
            assert "enable_web_search" not in args, args
        else:
            assert args["enable_web_search"] is True, args
            if FAIL_SHOTS == "all" or (
                FAIL_SHOTS == "2-no-key" and "frame for shot 2" in args["prompt"]
            ):
                raise guard.Refused("synthetic key-frame refusal")
        if endpoint == pipeline.IMAGE_EDIT:
            edit_calls.append(args)
            if FAIL_EDIT:
                if "New shot: frame for shot 2." in args["prompt"]:
                    raise RuntimeError("synthetic edit failure")
                return {"images": []}
        batch = next(image_batches)
        return {
            "images": [
                {"url": f"https://v3.fal.media/files/x/img{batch}-{n}.png"}
                for n in range(args.get("num_images", 1))
            ]
        }
    if endpoint == "fal-ai/veo3.1/fast/image-to-video":
        if FAIL_SHOTS == "2" and "motion for shot 2" in args["prompt"]:
            shot_two_attempts.append(args)
            if len(shot_two_attempts) == 1:
                raise RuntimeError("synthetic take 1 failure")
            raise guard.Refused("synthetic take 2 refusal")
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
guard.upload = lambda path: f"https://v3.fal.media/files/x/up-{Path(path).name}"
media.download = fake_download
if FAIL_SHOTS == "missing-part":
    real_still = media.still

    def remove_part_then_render_card(image, out, seconds):
        (out.parent / "part2.mp4").unlink()
        return real_still(image, out, seconds)

    media.still = remove_part_then_render_card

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
code = pipeline.main(
    ["briefs/01-ep-133.md", "--out", str(OUT), *sys.argv[3:]]
)  # extra args pass through, e.g. --expert auto
print("calls:", {e: calls.count(e) for e in sorted(set(calls))})
print("booked (max):", round(guard.spent(), 2))

assert code == 0, f"exit code {code}"
traces = sorted(OUT.glob("01-ep-133/*/traces.json"))[-1]
data = json.loads(traces.read_text(encoding="utf-8"))
steps = data["steps"]
if FRAMES_ONLY:
    assert data["output_video"] is None, data
    assert len(data["key_frames"]) == 3
    for index, frame in enumerate(data["key_frames"], start=1):
        assert frame["file"].endswith(f"/shot{index}_key.png"), frame
        assert (traces.parent / f"shot{index}_key.png").is_file(), frame
    assert not (traces.parent / "final.mp4").exists()
    assert not {
        pipeline.BASELINE,
        pipeline.VIDEO,
        pipeline.WATCH,
        pipeline.MUSIC,
    }.intersection(calls)
    assert not any(step["name"].startswith("end card") for step in steps)
    print("frames-only check: OK")
else:
    assert (traces.parent / "final.mp4").exists(), "no final.mp4"
fallbacks = [step for step in steps if "local key-frame push-in" in step["name"]]
if FAIL_SHOTS == "2":
    assert len(shot_two_attempts) == 2, shot_two_attempts
    assert len(fallbacks) == 1 and fallbacks[0]["name"].startswith("shot 2:"), fallbacks
    clip = traces.parent / "shot2_take_fallback.mp4"
    assert (
        clip.is_file()
        and media.has_audio(clip)
        and abs(media.duration(clip) - 6.0) < 0.1
    )
    assert (
        media._probe(
            clip, ["-select_streams", "v:0", "-show_entries", "stream=width,height"]
        )
        == "1920,1080"
    )
    assert all((traces.parent / f"part{i}.mp4").is_file() for i in (1, 2, 3))
    print("shot 2 push-in check: OK")
elif FAIL_SHOTS == "2-no-key":
    assert not fallbacks and "final_fallback" not in data
    assert any(
        step["name"] == "shot 2: no usable key frame, shot dropped" for step in steps
    )
    cut = next(step for step in steps if step["name"] == "cut and mix (ffmpeg, local)")
    assert cut["inputs"]["parts"] == ["part1.mp4", "part3.mp4", "part_end.mp4"], cut
    print("missing shot cut check: OK")
elif FAIL_SHOTS == "missing-part":
    missing = next(
        step for step in steps if step["name"] == "cut: missing parts skipped"
    )
    assert missing["inputs"]["files"] == ["part2.mp4"], missing
    cut = next(step for step in steps if step["name"] == "cut and mix (ffmpeg, local)")
    assert cut["inputs"]["parts"] == ["part1.mp4", "part3.mp4", "part_end.mp4"], cut
    assert cut["inputs"]["music"] is True, cut
    print("missing normalized part check: OK")
elif FAIL_SHOTS == "all":
    assert sum("no usable key frame" in step["name"] for step in steps) == 3
    assert data["final_fallback"]["source"] == "baseline.mp4", data
    assert (traces.parent / "final.mp4").read_bytes() == (
        traces.parent / "baseline.mp4"
    ).read_bytes()
    print("baseline fallback check: OK")
else:
    assert not fallbacks and "final_fallback" not in data
assert data.get("finished_at") and "error" not in data, data.get("error")
assert steps[0]["name"] == "research", steps[0]["name"]
research_step = steps[0]
result = research_step["outputs"]
spec_step = next(step for step in steps if step["name"].startswith("spec:"))
spec_prompt = spec_step["prompt"]["user"]
enabled = "--no-research" not in sys.argv[3:]
assert len(research_calls) == int(enabled), research_calls
assert research_source not in spec_prompt, spec_prompt
for step in steps:
    if step["id"] not in {research_step["id"], spec_step["id"]}:
        serialized_prompt = json.dumps(step["prompt"])
        assert research_header not in serialized_prompt, step["name"]
        assert research_source not in serialized_prompt, step["name"]
if enabled and not FAIL_RESEARCH:
    assert result["sources"] == [research_source], result
    assert result["dossier"]["facts"][0] == research_fact, result
    assert research_header in spec_prompt and research_fact in spec_prompt, spec_prompt
    assert research_fact in data["rubric"]["truths"], data["rubric"]
else:
    assert result["dossier"] is None, result
    assert result["reason"] == ("call failed" if enabled else "disabled"), result
    assert research_header not in spec_prompt, spec_prompt
print(
    "research check: OK",
    "enabled" if enabled and not FAIL_RESEARCH else result["reason"],
)

shortlist = next(step for step in steps if step["name"] == "shortlist: merge ballots")
short = shortlist["outputs"]
sol_only = "sol" in sys.argv[3:] or "--shortlist-judges=sol" in sys.argv[3:]
assert shortlist["inputs"]["mode"] == ("sol" if sol_only else "both")
models = [pipeline.JUDGE]
if not sol_only and pipeline.SHORTLIST_NEON != pipeline.JUDGE:
    models.append(pipeline.SHORTLIST_NEON)
assert sorted(shortlist_calls) == sorted(models), shortlist_calls
assert [ballot["model"] for ballot in short["ballots"]] == models, short
valid_ballots = {
    model: ([5, 2, 1] if model == pipeline.SHORTLIST_NEON else [1, 5, 9])
    for model in models
    if FAIL_SHORTLIST != "both"
    and not (FAIL_SHORTLIST == "neon" and model == pipeline.SHORTLIST_NEON)
}
if not valid_ballots:
    expected = [0, 1, 2]
elif len(valid_ballots) == 1:
    expected = next(iter(valid_ballots.values()))
else:
    expected = [5, 1, 2]
assert short["keep"] == expected, short
assert short["fallback"] == (not valid_ballots), short
expand = next(step for step in steps if step["name"].startswith("expand:"))
expanded_ideas = json.loads(
    expand["prompt"]["user"].split("\n\nIdeas to expand:\n", 1)[1]
)
assert [idea["idea"] for idea in expanded_ideas] == [f"i{i}" for i in expected], (
    expanded_ideas
)
print("shortlist check: OK", FAIL_SHORTLIST or ("sol" if sol_only else "both"))

if REF_FRAMES:
    initial = next(
        step for step in steps if step["name"] == "shot 1: 2 key-frame candidates"
    )
    assert initial["tool_calls"][0]["tool"] == pipeline.IMAGE, initial
    reference = initial["tool_calls"][0]["result"]["images"][1]["url"]
    assert data["ref_frames"]["reference_url"] == reference, data["ref_frames"]
    assert len(edit_calls) >= 2, edit_calls
    assert all(call["image_urls"] == [reference] for call in edit_calls), edit_calls
    assert not any(
        "New shot: frame for shot 1." in call["prompt"] for call in edit_calls
    )
    for number in (2, 3):
        assert any(
            f"New shot: frame for shot {number}." in call["prompt"]
            for call in edit_calls
        )
        names = [step["name"] for step in steps]
        for order in ("champion first", "challenger first"):
            assert f"shot {number}: key frame A vs B ({order})" in names, names
        selected = next(
            step
            for step in steps
            if step["name"] == f"shot {number}: reference frame selection"
        )
        assert selected["inputs"]["reference_url"] == reference, selected
        assert selected["outputs"]["used_reference"] is not FAIL_EDIT, selected
        fallbacks = [
            name
            for name in names
            if name.startswith(f"shot {number}:") and "edit fallback" in name
        ]
        assert bool(fallbacks) is FAIL_EDIT, names
    print(
        "reference-frame check: OK", "edit fallback" if FAIL_EDIT else "reference used"
    )
else:
    assert not edit_calls and "ref_frames" not in data

if FAIL_VIDEO_JUDGE:
    # every video judge failed: the run must still finish with final.mp4, traces.json and vs_baseline.error
    names = [s["name"] for s in steps]
    assert "error" in data.get("vs_baseline", {}), data.get("vs_baseline")
    reviews_failed = sum("review take 1: failed" in n for n in names)
    pair_fails = sum(
        n.startswith("shot") and "take 1 vs take 2" in n and "failed" in n
        for n in names
    )
    if FAIL_VIDEO_JUDGE == "all":
        assert reviews_failed == 3, names
    else:
        assert reviews_failed == 0 and pair_fails >= 3, names
    print(
        "judge-failure check: OK (final.mp4 made, vs_baseline.error recorded, take 1 kept)"
    )
if FAIL_PARTS:
    # a refused music prompt gets one neutral retry; a failed end card is left out; the run still finishes
    names = [s["name"] for s in steps]
    assert "music bed: failed, the film goes on without this part" in names, names
    assert "music bed (retry, neutral prompt)" in names, names
    assert "end card: failed, the film goes on without this part" in names, names
    assert (traces.parent / "music.wav").exists(), "no music after the retry"
    assert not (traces.parent / "part_end.mp4").exists(), "end card part made"
    print(
        "part-failure check: OK (music retried with the neutral prompt, no end card, final.mp4 made)"
    )
sys.exit(code)

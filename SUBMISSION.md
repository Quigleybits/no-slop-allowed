# Submission

Fill this in before the submission deadline and submit your fork link through the hackathon portal.

## Team

- **Team name**: Hex
- **Members**: Zak, Aidey
- **Hidden brief(s) run**: this harness (TypeScript, `src/`) ran 01 Louis Vuitton (1 of 3), 02 No Slop Allowed (1 of 2) and 03 Drake (1 of 1) in parallel across two fal keys; the team's second harness (Python, `harness/`) ran the remaining hidden videos.

## How it works

A creative-director loop, not a prompt-to-video wrapper. Every stage makes options, an internal judge scores them, and weak work is sent back before money is spent on generation. Input is a brief file or one plain sentence; output is a post-ready 1080×1920 video plus `traces.json`.

1. **Research.** Headless Chrome (Playwright) captures the brand site: real product photos, computed brand colours, the brand's own heading font and screenshots. A web-grounded search pulls what real customers say. Claude turns it into a brand sheet: specific truths, audience segments, verbatim customer phrases, honest objections, category clichés to avoid.
2. **Concepts → judge → loop.** 4 of 9 formats are written in one pass (always at least one face-led: talking UGC, silent UGC reaction, reply-to-comment, honest ad, street interview; plus product-narrates, mockumentary, beat piece, kinetic type). Formats used in recent runs of the same brief are skipped. A "demanding creative director" judge scores attention, insight, originality, feasibility and brand fit; below 6.5 the notes go back for another round.
3. **Plan → lint → judge → loop.** The winner becomes a timed shot plan, schema-checked with zod. An instant "AI tells" lint (ported from our NoteSurge writing evals) and a judge that asks "what makes this obviously AI-written?" send it back for a revision of the same draft.
4. **Images first.** The plan picks one of 10 cinematic looks (Portra daylight, CineStill night, Super 16 doc, direct flash…). 3 candidate look frames are generated, a vision judge picks one, and every keyframe uses it as a style reference, so the film feels shot on one camera.
5. **Generate.** Keyframes keep cast identity across shots; Veo 3.1 Fast animates talking shots (native lip-synced dialogue), silent reactions and b-roll; ElevenLabs makes VO and music. **The product is never drawn by a model**: product beats use the brand's real photo, cut out locally with rembg and composited in code, optionally over a generated empty scene. Every clip is frame-checked for AI artifacts and redone once; failures fall back to an animated still, so a run never dies.
6. **Compose in Remotion.** Code-drawn kinetic type, product motion, captions timed to the words actually spoken (local whisper), cuts and flashes on the music's beats (librosa), film grain, brand font, end card; speech-ducked music at -14 LUFS. ffmpeg is the fallback editor.
7. **Watch → redo → choose.** A video model watches the cut with sound, scores hook, craft and slop artifacts, and names the weakest shot. That shot is regenerated and the system keeps whichever cut scored higher.

Every prompt, model call, judge score, rejected concept, pick and timing is in `traces.json`. `viewer/` is a live page that shows each run unfolding (`npm run viewer`, then open `localhost:8765/viewer/`).

## How to run

Node 24, ffmpeg (libass), Google Chrome, `uv` (Python tools install themselves on first run).

```bash
npm install
node src/run.ts briefs/01-ep-133.md                      # a brief file
node src/run.ts "promote X's new thing https://x.com"    # or a plain-text prompt
FORMAT=silent_ugc node src/run.ts briefs/04-granola.md   # pin a format
node src/batch.ts briefs/hidden-*.md                     # several in parallel
```

Output: `outputs/<brief>/final.mp4` + `outputs/<brief>/traces.json` (latest run); every run is kept under `outputs/<brief>/runs/<run-id>/`.

Required environment variables (names only, no keys):
- `FAL_KEY`

Optional: `FAL_SLOTS` (account concurrency, default 2), `RUN_MINUTES` (time budget, default 14), `FORMAT`, `BRAIN_MODEL`, `VIDEO_JUDGE_MODEL`, `LLM_BACKEND=fal` (skip the local Claude CLI).

## Second harness: Python (`harness/`)

### How it works

This harness sets creative rules before it renders. It separates writing from judging across model families, and it tests every final film against a one-shot baseline.

1. **Bounded web research.** Before the rubric, Gemini 3.8 Flash runs one Exa web search call on `openrouter/router`. The spend guard limits it to 3 searches, 5 results per search, 2,000 characters per result, and 45 seconds. The prompt prefers camera-visible news and uses the third search for audience culture. The parser keeps the last complete dossier object and strips control characters. It caps the dossier at 4,000 ASCII bytes and passes it only to `spec` as reference data. Source URLs stay in `traces.json`, and the harness never opens them. This stage fails open on refusal, error, timeout, bad JSON, or low confidence.
2. **Rubric, taste, expert cards, and v3 prompts.** `--prompts v3` loads the v3 prompts for `spec`, `shortlist`, `expand`, and `pick`. Claude Opus 5.5 writes a rubric from the brief and any dossier: audience, objective, product truths, must-haves, and banned cliches. It picks one taste card (`stop-the-scroll`, `earn-trust`, or `delight`) that pairs shared craft rules with a point of view and a "never" list. With `--expert auto`, it also routes 2 of 5 expert cards (`product-cinema`, `handmade-animation`, `human-documentary`, `surreal-metaphor`, or `graphic-set`) that define a medium and 3-shot grammar. Opus writes 12 distinct one-line ideas and never judges.
3. **Two-judge shortlist, expansion, and edit.** GPT-6 Sol and Gemini 4 Neon shortlist 3 of the 12 ideas in parallel. The harness merges their ballots by rank points (3, 2, 1; ties go to Sol). If one judge fails, the other decides. If both fail, the first 3 ideas stay. Opus expands the 3 winners into 3-shot films with a style bible, applying the routed expert cards. GPT-6 Sol weights novelty double, picks one winner, and edits its key-frame and motion prompts for clean rendering and varied shot framing.
4. **Exact product naming, reference frames, and swapped pairwise judging.** Every key-frame prompt with the product names the exact brand, model, and physical form, never a generic word. It describes recurring characters and objects in the same words across shots. Nano Banana Pro renders 2 key frames per shot at 2K. The key-frame call asks for web search and retries once without that flag if refused. With `--ref-frames`, shot 1 runs first, and shots 2 and 3 pass shot 1's winning URL to `fal-ai/nano-banana-pro/edit`. The edit prompt forbids copying composition, setting, or camera position. It keeps only the character, product, medium, palette, and lighting so the same character and product appear in every shot. Any edit failure falls back to text-to-image. Gemini 3.8 Flash compares A and B in both orders at once to remove position bias. Challengers must win both orders. Weak winners get one narrow fix that must beat the champion in both orders.
5. **Veo 3.1 Fast, small judge proxies, and fail-open assembly.** Veo 3.1 Fast animates winning key frames at 6 s, 1080p, 16:9, with native sound. `ffprobe` checks length and audio. For video judges, `ffmpeg` builds `640x360` proxies without metadata, capped at 12 MB combined per judge call. Assembly uses the full 1080p clips. Gemini 3.8 Flash reviews take 1 on its proxy and allows one pairwise redo. If review, take 2, or comparison fails, take 1 stays. Lyria 3 Pro writes an instrumental music bed, retries once with a neutral prompt on failure, or lets the film finish without music. Nano Banana Pro renders the end card and drops out on failure. `ffmpeg` normalises shots, holds the end card for 3 s, joins parts, and mixes audio.
6. **Baseline check, time budget, and spend guard.** In parallel, Veo text-to-video builds a one-shot baseline. At the end, the video judge scores `final.mp4` against the baseline on proxies in both orders and records `vs_baseline` (fail-open). `--budget-min 12` sets a 12-minute time budget that skips optional repairs, retries, or baseline checks when time runs short. If a shot has no usable video take, a slow push-in on its key frame takes its place. A shot with no key frame is dropped, and if no shot is left, the baseline becomes `final.mp4`. The spend guard (`harness/guard.py`) allowlists every endpoint, model, argument, and reference URL before any request goes out. The harness writes `traces.json` after every step.

### How to run

Needs Python 3.12, `ffmpeg`, and `ffprobe` on `PATH`. Set `FAL_KEY`, or set `FAL_ENV_FILE` to a `.env` file with `FAL_KEY`.

```bash
python -m venv .venv
.venv/Scripts/pip install -r requirements.txt  # Linux/macOS: .venv/bin/pip
.venv/Scripts/python -m harness.pipeline <briefs> --prompts v3 --ref-frames --expert auto --budget-min 12
```

Pass one or more brief files to run in parallel. Each run writes `final.mp4` and `traces.json` under `outputs/<brief>/<run>/`, where the run folder name gives the start time, models and settings.

Optional flags: `--no-research`, `--shortlist-judges sol`, `--taste NAME`, `--expert NAME`, `--planner MODEL`, `--judge MODEL`, `--frames-only`, `--out DIR`.

Offline checks: `python -m unittest discover tests` and `python tests/dry_run.py <fixtures> <out>`.

### Notes for judges

- **Complete traces.** `traces.json` logs the dossier, sources, rubric, taste and expert cards, 12 ideas, shortlist ballots and rank points, swapped votes, reference-frame selection, repairs, skips, fallbacks, and `vs_baseline`.
- **Cross-family judging.** Opus writes; GPT-6 Sol and Gemini 4 Neon shortlist; GPT-6 Sol picks and edits concepts; Gemini 3.8 Flash judges frames and video.
- **Fail-open execution.** Research, shortlist judges, image edits, video reviews, music, end cards, and baseline checks all fail open so runs still finish with `final.mp4` and `traces.json`.

## Outputs

Include the final video (repo path or public link) and `traces.json` path for each hidden brief:

| Brief | Final video | Trace |
|---|---|---|
| hidden-01-louis-vuitton | [outputs/hidden-01-louis-vuitton/final.mp4](outputs/hidden-01-louis-vuitton/final.mp4) (25.9 MB, 24.9s) | [outputs/hidden-01-louis-vuitton/traces.json](outputs/hidden-01-louis-vuitton/traces.json) |
| hidden-02-no-slop-allowed | [outputs/hidden-02-no-slop-allowed/final.mp4](outputs/hidden-02-no-slop-allowed/final.mp4) (29.3 MB, 25.8s) | [outputs/hidden-02-no-slop-allowed/traces.json](outputs/hidden-02-no-slop-allowed/traces.json) |
| hidden-03-drake | [outputs/hidden-03-drake/final.mp4](outputs/hidden-03-drake/final.mp4) (16.0 MB, 22.5s) | [outputs/hidden-03-drake/traces.json](outputs/hidden-03-drake/traces.json) |
| hidden-lv (Python harness, film 1) | [outputs/hidden-lv/20261128-154045_veo3.1-fast_1920x1080_nbpro-2k_audio-on_expert-auto/final.mp4](outputs/hidden-lv/20261128-154045_veo3.1-fast_1920x1080_nbpro-2k_audio-on_expert-auto/final.mp4) | [outputs/hidden-lv/20261128-154045_veo3.1-fast_1920x1080_nbpro-2k_audio-on_expert-auto/traces.json](outputs/hidden-lv/20261128-154045_veo3.1-fast_1920x1080_nbpro-2k_audio-on_expert-auto/traces.json) |
| hidden-ai-slop (Python harness) | [outputs/hidden-ai-slop/20261128-154051_veo3.1-fast_1920x1080_nbpro-2k_audio-on_expert-auto/final.mp4](outputs/hidden-ai-slop/20261128-154051_veo3.1-fast_1920x1080_nbpro-2k_audio-on_expert-auto/final.mp4) | [outputs/hidden-ai-slop/20261128-154051_veo3.1-fast_1920x1080_nbpro-2k_audio-on_expert-auto/traces.json](outputs/hidden-ai-slop/20261128-154051_veo3.1-fast_1920x1080_nbpro-2k_audio-on_expert-auto/traces.json) |
| hidden-lv (Python harness, film 2) | [outputs/hidden-lv/20261128-154630_veo3.1-fast_1920x1080_nbpro-2k_audio-on_expert-auto/final.mp4](outputs/hidden-lv/20261128-154630_veo3.1-fast_1920x1080_nbpro-2k_audio-on_expert-auto/final.mp4) | [outputs/hidden-lv/20261128-154630_veo3.1-fast_1920x1080_nbpro-2k_audio-on_expert-auto/traces.json](outputs/hidden-lv/20261128-154630_veo3.1-fast_1920x1080_nbpro-2k_audio-on_expert-auto/traces.json) |

## Notes for judges

Hidden runs: the three videos above ran in parallel across two fal keys on a lean 12-minute budget per brief (one look frame, at most 3 generated clips), which skipped the second concept round, plan revisions, clip QC and the redo loop that our starter-brief runs used. No Slop Allowed's original run stalled in the shared key's queue; the harness resumed it from its saved plan on the other key (`src/resume.ts`), so its trace carries research, concepts and plan from the first run and generation from the resumed one. Our better starter-brief runs (Minor Figures "Named For The Wand", Nike) are in `outputs/` with their traces and a one-shot baseline for comparison. The live run viewer (`npm run viewer`, `viewer/`) shows every decision.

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

## Outputs

Include the final video (repo path or public link) and `traces.json` path for each hidden brief:

| Brief | Final video | Trace |
|---|---|---|
| hidden-01-louis-vuitton | [outputs/hidden-01-louis-vuitton/final.mp4](outputs/hidden-01-louis-vuitton/final.mp4) (25.9 MB, 24.9s) | [outputs/hidden-01-louis-vuitton/traces.json](outputs/hidden-01-louis-vuitton/traces.json) |
| hidden-02-no-slop-allowed | [outputs/hidden-02-no-slop-allowed/final.mp4](outputs/hidden-02-no-slop-allowed/final.mp4) (29.3 MB, 25.8s) | [outputs/hidden-02-no-slop-allowed/traces.json](outputs/hidden-02-no-slop-allowed/traces.json) |
| hidden-03-drake | [outputs/hidden-03-drake/final.mp4](outputs/hidden-03-drake/final.mp4) (16.0 MB, 22.5s) | [outputs/hidden-03-drake/traces.json](outputs/hidden-03-drake/traces.json) |

## Notes for judges

Hidden runs: the three videos above ran in parallel across two fal keys on a lean 12-minute budget per brief (one look frame, at most 3 generated clips), which skipped the second concept round, plan revisions, clip QC and the redo loop that our starter-brief runs used. No Slop Allowed's original run stalled in the shared key's queue; the harness resumed it from its saved plan on the other key (`src/resume.ts`), so its trace carries research, concepts and plan from the first run and generation from the resumed one. Our better starter-brief runs (Minor Figures "Named For The Wand", Nike) are in `outputs/` with their traces and a one-shot baseline for comparison. The live run viewer (`npm run viewer`, `viewer/`) shows every decision.

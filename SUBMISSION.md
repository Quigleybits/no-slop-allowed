# Submission

Fill this in before the submission deadline and submit your fork link through the hackathon portal.

## Team

- **Team name**:
- **Members**:
- **Hidden brief(s) run**:

## How it works

A creative-director loop, not a prompt-to-video wrapper. Every stage writes options, an internal judge scores them, and weak work gets sent back before any expensive generation happens.

1. **Research.** It scrapes the brief's site for copy, colours, product photos and the logo. A web-grounded search pulls what real customers say (reviews, Reddit, comments), and Claude turns it all into a brand sheet: specific truths, audience segments, verbatim customer phrases, honest objections, category clichés to avoid, and a precise physical description of the product.
2. **Concepts.** It samples 4 formats from a menu of 8. One is always creator-led UGC, and formats used in recent runs of the same brief are skipped. It writes one concept per format in parallel.
3. **Judge, then loop.** A separate "demanding creative director" judge scores each concept on attention in the first 2 seconds, insight, originality, feasibility and brand fit. Below 7.5/10, its notes go back to the writers for another round.
4. **Plan, then judge.** The winner becomes a timed shot plan (talking / broll / product / type shots, dialogue, VO, music, look, captions). A second judge checks the hook, word counts, ad-speak and AI weak spots, and sends it back if needed.
5. **Generate with options.** Each keyframe gets 2 candidates and a vision judge picks the stronger one or rejects both. Talking shots use Veo 3.1 with native lip-synced dialogue, with one cast portrait reused so the face stays consistent. B-roll and product shots use Kling 4 from real brand photos. VO comes from ElevenLabs v3 and the music bed from ElevenLabs Music. Every clip is frame-checked for AI artifacts and regenerated once if it fails. Anything that still fails falls back to an animated still, so a run never dies.
6. **Assemble.** ffmpeg renders 1080×1920 with captions and typography drawn in code (never generated text), music ducked under speech, loudness at -14 LUFS, and a brand end card.
7. **Final review, then loop.** A video model watches the cut with sound, scores the hook, craft and slop artifacts, and names the weakest shot. That shot is regenerated with the fix and recut, and the system keeps whichever cut scored higher.

Everything (prompts, every model call, judge scores, rejected concepts, picks, timings) is logged to `traces.json`.

## How to run

Node 24, ffmpeg with libass. One key (`FAL_KEY`) covers all models, including Claude via fal's OpenRouter endpoint.

```bash
npm install
node src/run.ts briefs/01-ep-133.md        # one brief
node src/batch.ts briefs/hidden-*.md       # several in parallel
```

Output: `outputs/<brief>/final.mp4` + `outputs/<brief>/traces.json` (latest run), and every run kept under `outputs/<brief>/runs/<run-id>/`.

Required environment variables (names only, no keys):
- `FAL_KEY`

Optional: `RUN_MINUTES` (time budget per run, default 14), `BRAIN_MODEL`, `VIDEO_JUDGE_MODEL`, `FAL_CONCURRENCY`.

## Outputs

Include the final video (repo path or public link) and `traces.json` path for each hidden brief:

| Brief | Final video | Trace |
|---|---|---|
| Hidden brief 1 | | |
| Hidden brief 2 | | |

## Notes for judges

Anything worth flagging about what worked, what broke or what you would build next.

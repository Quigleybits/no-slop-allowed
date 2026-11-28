# 2-minute pitch

Have open: the run viewer (`npm run viewer`, then `localhost:8765/viewer/`) on the best hidden-brief run, and two finished videos from different briefs ready to play.

---

**0:00 to 0:15. The problem**
Making a video from a prompt takes thirty seconds. Knowing what to make takes taste. So we didn't build a video generator. We built a creative director that argues with itself before it spends a cent.

**0:15 to 0:45. Research and the concept tournament** (viewer: Research, then Concepts)
It opens the brand's real website in a browser and pulls real product photos, the brand's colours and its actual font. Then it searches what real customers say, complaints included.
It pitches four ideas in four different formats: silent UGC, a talking creator, a mockumentary, a beat-driven piece. A separate judge, prompted as a demanding creative director, scores each one on the first two seconds, insight, originality and whether we can actually make it. Weak ideas go back with notes. Everything it rejected is in the trace.

**0:45 to 1:10. Taste and the no-slop rules** (viewer: Shot plan, then Look frames)
The plan gets an automatic AI-tells check (no "game-changer", no em dashes, no lists of three), then a second judge asks "what makes this obviously AI-written?"
Images come first: it generates three candidate looks (film stock, light, grade), picks the most cinematic, and shoots every frame in that look.
And one hard rule: the product is never drawn by a model. It's the brand's real photo, cut out and composited in code. That's why the product never melts.

**1:10 to 1:40. The output** (play video 1, then video 2)
Captions timed to the words actually spoken, cuts on the beat, type drawn in code so it's pixel-sharp.
Different brief, completely different film. It remembers what it made before and won't repeat a format.

**1:40 to 2:00. It checks its own work** (viewer: Cut + video-model review)
Finally a second model watches the cut with sound, scores the hook and lists every AI artifact it spots. The worst shot gets regenerated and the system ships whichever cut scored higher.
One command, a brief or a single sentence in, a post-ready video and a full trace of every decision out.

---

**If asked**
- *Models:* Claude Opus 5.5 (research, concepts, judges), Veo 3.1 Fast (talking, reaction and b-roll), Nano Banana Pro and Seedream 5.5 (keyframes and looks), ElevenLabs (voice and music), Gemini (watches the final cut). All on fal.
- *Local, no API:* Playwright, rembg cutouts, whisper word timings, librosa beats, Remotion render.
- *Reliability:* every step has a fallback (a failed clip becomes an animated still), runs have a time budget, and fal jobs are queued and never double-billed.
- *What's next:* real-creator footage libraries for UGC, posting plus view-count feedback so the judge learns from what actually performs.

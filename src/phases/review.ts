import { Trace, note } from "../lib/trace.ts";
import { upload } from "../lib/fal.ts";
import { watchVideo, parseJSON, chatJSON } from "../lib/llm.ts";
import { MODELS } from "../config.ts";
import type { Plan } from "./plan.ts";
import type { Concept } from "./concepts.ts";

export type Review = {
  score: number;
  hook: number;
  craft: number;
  slop_artifacts: string[];
  weakest_shot: string | null; // shot id, e.g. "s3"
  fix: string; // prompt correction for the weakest shot
  summary: string;
};

/** A second model actually watches the cut, like a viewer would. */
export async function review(file: string, plan: Plan, concept: Concept, trace: Trace, label: string): Promise<Review> {
  return trace.step(`final-review-${label}`, { phase: "judge", model: MODELS.video, inputs: { file } }, async (s) => {
    const url = await upload(file);
    let starts = 0;
    const timeline = plan.shots.map((sh) => `${sh.id} ${sh.type} ${starts.toFixed(1)}-${(starts += sh.duration_s).toFixed(1)}s`).join(", ");
    const prompt = `Watch this vertical ad with sound. Concept: "${concept.title}": ${concept.logline}
Timeline: ${timeline}, then end card.
Judge it as a viewer scrolling TikTok and as a strict creative director:
- hook (1-10): would you stop scrolling in the first 2 seconds?
- craft (1-10): edit, pacing, audio mix, lip sync, captions, coherence.
- slop_artifacts: list every AI tell you notice (morphing, bad hands, uncanny faces, garbled text, fake logos, robotic voice, mismatched lip sync).
- weakest_shot: the id of the single shot that most hurts the video (or null), and fix: a concrete prompt correction for regenerating it.
- score (1-10) overall.
Return ONLY JSON: {"score":0,"hook":0,"craft":0,"slop_artifacts":[],"weakest_shot":"s1","fix":"","summary":"two sentences"}`;
    s.prompt = prompt;
    let rv: Review;
    try {
      rv = parseJSON<Review>(await watchVideo(url, prompt, "You are an expert short-form video critic. Be honest and specific."));
    } catch (e: any) {
      note(`video review failed (${e.message}); falling back to a plan-only review`);
      rv = await chatJSON<Review>({ model: MODELS.brain, user: `${prompt}\n\n(You cannot see the video; review the plan instead.)\nPLAN: ${JSON.stringify(plan)}`, temperature: 0.2, maxTokens: 4000, label: "review:fallback" });
    }
    note(`review ${label}: score ${rv.score} hook ${rv.hook} craft ${rv.craft}; weakest ${rv.weakest_shot}`);
    s.outputs = { ...rv, video_url: url };
    return rv;
  });
}

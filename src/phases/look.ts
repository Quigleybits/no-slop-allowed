import path from "node:path";
import { Trace, note } from "../lib/trace.ts";
import { falRun, mediaUrl, download } from "../lib/fal.ts";
import { chatJSON } from "../lib/llm.ts";
import { FAL, MODELS, BUDGET } from "../config.ts";
import { LOOKS } from "../looks.ts";
import { pairwise } from "../lib/pairwise.ts";
import { renderTaste } from "../taste.ts";
import type { Research } from "./research.ts";
import type { Plan } from "./plan.ts";

export type LookFrame = { url: string; local: string; recipe: string };

/**
 * Images first: before any shot is made, generate a few candidate hero frames of the film's look,
 * let a vision judge pick the most cinematic, and use it as the style reference for every keyframe.
 */
export async function lookFrame(plan: Plan, r: Research, trace: Trace, dir: string): Promise<LookFrame | null> {
  return trace
    .step("look-frame", { phase: "look", model: FAL.textToImage, inputs: { look: plan.look, look_id: plan.look_id } }, async (s) => {
      const lib = LOOKS.find((l) => l.id === plan.look_id);
      const recipe = [lib?.recipe, plan.look].filter(Boolean).join(". ");
      const hero = plan.shots.find((x) => x.type === "broll") ?? plan.shots.find((x) => x.type !== "type") ?? plan.shots[0];
      const prompt = `${hero.keyframe_prompt}. ${recipe}. Cinematic still frame from a premium vertical ad, 9:16, considered composition, real textures. No text, no logos, no watermark.`;
      s.prompt = prompt;
      const n = BUDGET.lookOptions;
      const opts = await Promise.allSettled(
        Array.from({ length: n }, () => falRun(FAL.textToImage, { prompt, image_size: { width: 1440, height: 2560 }, output_format: "jpeg", num_images: 1 }, { timeoutMs: 150_000 })),
      );
      const urls = opts.flatMap((o) => (o.status === "fulfilled" ? [mediaUrl(o.value)] : []));
      if (!urls.length) return null;
      let choice = 0;
      if (urls.length === 2) {
        // Pairwise A/B (both orders), ported from Aidey's harness.
        const pw = await pairwise("image", urls[0], urls[1], `These are candidate look frames for a vertical ad for ${r.brand}. Intended look: ${recipe}.\n${renderTaste(r.taste)}\nWhich one would a top cinematographer choose to set the tone of the whole film: more cinematic, more specific, less "AI stock", no plastic skin or warped anatomy?`, "look").catch(() => null);
        choice = pw && pw.winner === urls[1] ? 1 : 0;
        const local = await download(urls[choice], path.join(dir, "look.jpg"));
        s.outputs = { candidates: urls, chosen: urls[choice], recipe, judged: "pairwise", votes: pw?.votes, reason: pw?.reason };
        return { url: urls[choice], local, recipe };
      }
      try {
        const pick = await chatJSON<{ choice: number; why: string }>({
          model: MODELS.brain,
          user: `${urls.length} candidate look frames (index 0..${urls.length - 1}) for a vertical ad for ${r.brand}. Intended look: ${recipe}.
Pick the one a top cinematographer would choose to set the visual tone of the whole film: most cinematic, most specific, least "AI stock". Penalise plastic skin, over-smooth CGI, generic gloss, warped anatomy.
Return JSON {"choice": index, "why": "one sentence"}`,
          images: urls,
          temperature: 0.2,
          maxTokens: 800,
          label: "pick:look",
        });
        choice = Math.min(Math.max(0, pick.choice), urls.length - 1);
        note(`look frame: picked ${choice + 1}/${urls.length}: ${pick.why}`);
      } catch (e: any) {
        note(`look pick failed: ${e.message}`);
      }
      const local = await download(urls[choice], path.join(dir, "look.jpg"));
      s.outputs = { candidates: urls, chosen: urls[choice], recipe };
      return { url: urls[choice], local, recipe };
    })
    .catch(() => null);
}

import { Trace, note } from "../lib/trace.ts";
import { chatJSON } from "../lib/llm.ts";
import { MODELS, BUDGET, ELEVEN_VOICES, FEMALE_VOICES, MALE_VOICES } from "../config.ts";
import { FORMATS } from "../formats.ts";
import { LOOKS } from "../looks.ts";
import { z } from "zod";
import { lintLines } from "../lib/tells.ts";
import { renderTaste } from "../taste.ts";
import { renderExpert } from "../experts.ts";

// Schema check on the plan: catches missing/invalid fields before we spend money generating shots.
const ShotZ = z.object({
  type: z.enum(["talking", "reaction", "broll", "product", "type"]),
  duration_s: z.coerce.number().positive(),
  keyframe_prompt: z.string().default(""),
  motion_prompt: z.string().default(""),
  dialogue: z.string().optional(),
  on_screen_text: z.string().optional(),
}).passthrough().superRefine((s, ctx) => {
  if (s.type === "talking" && !s.dialogue?.trim()) ctx.addIssue({ code: "custom", message: "talking shot needs dialogue" });
  if (s.type === "type" && !s.on_screen_text?.trim()) ctx.addIssue({ code: "custom", message: "type shot needs on_screen_text" });
  if (s.type !== "type" && s.type !== "product" && !s.keyframe_prompt.trim()) ctx.addIssue({ code: "custom", message: `${s.type} shot needs keyframe_prompt` });
});
const PlanZ = z.object({
  shots: z.array(ShotZ).min(3).max(8),
  cast: z.array(z.object({ name: z.string(), description: z.string() })).default([]),
  narrator_voice: z.string().nullish().transform((v) => v ?? "George"),
  vo_style: z.string().nullish().transform((v) => v ?? ""),
  captions: z.enum(["tiktok", "doc", "minimal", "none"]).catch("tiktok"),
  look_id: z.string().default("portra_daylight"),
  look: z.string().default(""),
  type_style: z.object({ bg: z.string(), fg: z.string(), accent: z.string(), font: z.string() }).passthrough(),
  end_card: z.object({ line: z.string(), cta: z.string() }),
}).passthrough();
import type { Brief, Research } from "./research.ts";
import type { Concept } from "./concepts.ts";

export type Shot = {
  id: string;
  type: "talking" | "reaction" | "broll" | "product" | "type";
  duration_s: number;
  keyframe_prompt: string; // still image to animate (talking/broll/product)
  motion_prompt: string; // what moves, camera move
  dialogue?: string; // talking: the exact words the person says on camera
  speaker?: string; // talking: which cast member
  vo?: string; // voiceover line over this shot
  on_screen_text?: string; // short overlay text
  uses_product_photo?: boolean; // product/broll: start from a real brand photo
  product_image_index?: number;
  scene_prompt?: string; // product shots: background scene (WITHOUT the product) the real cutout is composited into
  motion?: "push-in" | "pull-out" | "pan-left" | "pan-right" | "parallax" | "drop"; // code-animated product/still shots
};

export type Plan = {
  title: string;
  format: string;
  aspect: "9:16";
  cast: { name: string; description: string; voice?: string }[]; // consistent people across talking shots
  narrator_voice: string; // ElevenLabs voice name for VO
  vo_style: string; // delivery notes, e.g. "[whispers] hushed, deadpan"
  music: { prompt: string; volume: number } | null;
  captions: "tiktok" | "doc" | "minimal" | "none";
  look_id: string; // one of LOOKS
  look: string; // global visual style appended to every keyframe prompt
  look_frame_url?: string; // set by the look stage: style reference for every keyframe
  type_style: { bg: string; fg: string; accent: string; font: "bold" | "serif" | "mono" | "rounded" };
  shots: Shot[];
  end_card: { line: string; cta: string };
  post?: { caption: string; sound_suggestion: string };
};

type PlanVerdict = { score: number; pass: boolean; problems: string[]; fixes: string; cold_viewer_takeaway?: string; makes_sense?: boolean };

function context(brief: Brief, r: Research, c: Concept) {
  const f = FORMATS.find((x) => x.id === c.format)!;
  return `BRIEF: ${brief.raw}

BRAND SHEET: ${JSON.stringify({ ...r, images: undefined, logo: r.logo?.description ?? null })}

REAL PRODUCT PHOTOS AVAILABLE (index: description):
${r.images.map((im, i) => `${i}: [${im.kind}] ${im.description}`).join("\n") || "none: product shots will be generated from the product_appearance description"}

${(c as any).story ? `STORY: ${(c as any).story}\n` : ""}${renderTaste(r.taste)}

${renderExpert((c as any).expert)}
${(c as any).inserts_expert && (c as any).inserts_expert !== (c as any).expert ? `INSERTS (b-roll / cutaway shots) use this second medium:\n${renderExpert((c as any).inserts_expert)}\nWrite those keyframe_prompts in that medium (e.g. "stop-motion clay miniature of…", "photoreal, one impossible element:…").` : ""}

CHOSEN CONCEPT (format: ${f.name}, ${f.craft}):
${JSON.stringify(c, null, 1)}`;
}

const SHOT_RULES = `SHOT TYPES:
- talking: a cast member speaks "dialogue" to camera. duration 4, 6 or 8s; the dialogue must fit comfortably with room to breathe (max 2 words per second: 8 words in 4s, 12 in 6s, 16 in 8s), otherwise lip sync breaks. Microphones, if any, are plain black with no logo. keyframe_prompt describes the person, framing and setting (phone selfie / handheld interview). Never have them hold or operate the product with their hands in close-up.
- reaction: a person looks into their phone camera and reacts WITHOUT speaking (shock, disbelief, slow realisation, relief). 4s. keyframe_prompt = the person, framing, setting; motion_prompt = the exact facial reaction beat by beat. Put the text hook in on_screen_text (lowercase, buyer's words, max 14 words); it stays on screen from frame 1.
- broll: generated cinematic scene, 3-6s. keyframe_prompt = a photographic still; motion_prompt = the camera/subject movement. The product must NOT appear in broll (image models draw it wrong); show people, places, moments, hands, the world around it.
- product: the REAL product photo, cut out and composited in code, 2-4s. Set uses_product_photo=true + product_image_index (pick the cleanest packshot), "motion" (push-in, pull-out, pan-left, pan-right, parallax, drop), and optionally "scene_prompt": an empty background scene to place it in (e.g. "a cluttered bedroom desk at night, warm lamp, empty space in the centre of the frame"); leave scene_prompt empty for a clean brand-colour background. This is the ONLY way the product appears on screen.
PRODUCT RULE: never describe the product in keyframe_prompt for talking, reaction or broll shots. Keep it out of frame or out of focus; the real product only appears in product shots.
- type: typography card, 1-4s, on_screen_text required (max 7 words), no keyframe needed.
SCRIPT STRUCTURE (short-form social; every format follows this arc, timed):
- 0-2s HOOK: one line or image that opens a loop the viewer needs closed (a surprising claim, a confession, a question, a POV). Readable with sound off.
- 2-8s TENSION: the specific problem or desire, in the buyer's own words from the research. One concrete detail, not a summary.
- TURN: the product enters as the answer. Name it and say or show in plain words WHAT IT DOES about the tension (the specific feature that fixes it). Never leave the viewer to infer the link.
- PROOF: the proof moment: the product visibly DOING the 0 to 1 (the result appearing, the feature in action, the before becoming the after), shown with the real product images, not a pretty packshot. One concrete, checkable detail.
- PAYOFF: close the loop the hook opened, ideally with a callback or twist; then the end card.
REAL PEOPLE: no cast member, keyframe, voice or line may depict, imitate or sound like a real person (artist, celebrity, public figure). Cast fictional fans/creators only; music must not imitate a specific artist's voice or song.
PACE: fast. The first spoken line is 6 words or fewer. Talking lines are short (4-10 words) and punchy; cut every 1.5-3s; no shot over 4s except a talking line that needs it. Kill any line that doesn't push the story forward.
TONE: positive. The product is the hero of the turn and the payoff; give it at least two product beats (different real images / angles) and let the last line make the viewer want it. No cynicism about the brand, its price or its buyers.
TEXT: put the hook or interview question in shot 1's on_screen_text; it stays on screen until the product turn, so phrase it to read well for the whole stretch (max 9 words).
Every line must make sense to a stranger scrolling past who has never heard of the brand. Jokes must land without context. Each beat must logically follow the last.

CINEMATOGRAPHY (this is what separates an ad from slop; follow it):
- Shot 1 is the most visually arresting frame in the film: an extreme close-up, an unusual angle, motion already happening, or a striking light source. Never open on a static medium shot.
- Every cut changes shot size AND angle from the previous shot (ECU / close / medium / wide; eye-level / low / high / top-down / over-the-shoulder / POV). No two consecutive shots alike.
- Build depth: something in the foreground (out of focus), the subject, a lit background. Name the light source in every keyframe_prompt (window at golden hour, neon sign, laptop glow, practical lamp, car headlights, overhead sun through trees).
- Motivated camera movement, written into motion_prompt: slow push-in on a reveal, handheld follow while walking, whip pan into the next beat, rack focus from foreground to subject, top-down hands. Never "camera stays still".
- Insert shots of hands, textures and small details make it feel filmed by a person.
- Talking heads: the creator is somewhere with character (driver's seat of a parked car, kitchen counter at night, walking down a street, gym floor, cluttered bedroom desk, train), framed slightly off-centre, phone at arm's length just above eye level, natural light on their face. Never a blank wall or a generic office.
- Banned: stock-photo smiles, people posing for camera, sterile offices, symmetrical centred medium shots back to back, empty corporate interiors.

BUDGET: at most 4 generated motion shots (talking + reaction + broll combined). Use product and type shots for the rest: they render instantly. Short punchy shots beat long ones.
Rules: total 15-30s. First shot IS the hook. Last shot leads into the end card. keyframe prompts must be concrete photography (lens, light, setting, wardrobe, mess) with no text, signage or logos in frame. Product must never carry invented text. vo lines must fit their shot (about 2.5 words per second).
MUSIC: it must feel like a sound a creator picked on TikTok, not commissioned ad music. Base it on the brand sheet's trending_sounds. Talking-head formats: music is optional and very low (volume 0.12-0.18) or null; real creators often post talking videos with no music. Silent and beat formats: music carries the piece (volume 0.5-0.8).

LOOKS (pick the one that best fits this concept and brand, and say why in "look"):
${LOOKS.map((l) => `- ${l.id}: ${l.name}: ${l.recipe} (fits: ${l.fits})`).join("\n")}
Voices available. Female: ${FEMALE_VOICES.join(", ")}. Male: ${MALE_VOICES.join(", ")}. Each cast member's voice must match their gender and age; describe each cast member's gender explicitly in their description. vo_style may use ElevenLabs v3 audio tags like [whispers], [laughs], [sighs], [excited].`;

async function writePlan(brief: Brief, r: Research, c: Concept, fixes: string, prev: Plan | null): Promise<Plan> {
  const f = FORMATS.find((x) => x.id === c.format)!;
  const prompt = `${context(brief, r, c)}

${SHOT_RULES}

${prev ? `YOUR PREVIOUS DRAFT:\n${JSON.stringify(prev)}\n\nTHE JUDGE'S NOTES ON IT:\n${fixes}\n\nRevise that draft: keep what works, change only what the notes call out.\n` : ""}
Write the production plan. Captions style default for this format: ${f.captions}.
Return JSON:
{"title":"", "format":"${c.format}", "aspect":"9:16",
 "cast":[{"name":"", "description":"age, look, wardrobe, energy: specific and real, cast from the audience segment", "voice":"one of the voice names that fits this person's age, gender and energy (each cast member a different voice)"}],
 "narrator_voice":"one of the voice names", "vo_style":"",
 "music": {"prompt":"in the style of one of the brand sheet's trending_sounds: genre, tempo, instrumentation, texture; instrumental", "volume":0.25} or null,
 "post": {"caption":"the TikTok/IG caption in the buyer's voice, lowercase, max 150 chars, 2-3 niche hashtags at the end", "sound_suggestion":"which trending sound to add in-app when posting, and why"},
 "captions":"${f.captions}",
 "look_id":"one of the LOOKS ids",
 "look":"one line adapting that look to this film (palette, lens, texture)",
 "type_style":{"bg":"#hex","fg":"#hex","accent":"#hex","font":"bold|serif|mono|rounded"},
 "shots":[{"id":"s1","type":"","duration_s":0,"keyframe_prompt":"","motion_prompt":"","dialogue":"","speaker":"","vo":"","on_screen_text":"","uses_product_photo":false,"product_image_index":0,"motion":"push-in","scene_prompt":""}],
 "end_card":{"line":"short brand line","cta":"short call to action"}}`;
  return chatJSON<Plan>({ model: MODELS.brain, user: prompt, temperature: prev ? 0.5 : 0.8, maxTokens: 12000, label: prev ? "plan:revise" : "plan" });
}

async function judgePlan(brief: Brief, r: Research, c: Concept, p: Plan): Promise<PlanVerdict> {
  const lint = lintLines([
    ...p.shots.flatMap((s) => [
      { where: `${s.id}.dialogue`, text: s.dialogue ?? "" },
      { where: `${s.id}.vo`, text: s.vo ?? "" },
      { where: `${s.id}.on_screen_text`, text: s.on_screen_text ?? "" },
    ]),
    { where: "end_card", text: `${p.end_card?.line ?? ""} ${p.end_card?.cta ?? ""}` },
  ]);
  if (lint.length) note(`writing lint: ${lint.length} issue(s): ${lint.slice(0, 4).join(" | ")}`);
  const prompt = `${context(brief, r, c)}

${SHOT_RULES}

PRODUCTION PLAN TO REVIEW:
${JSON.stringify(p, null, 1)}

You are the internal quality judge. Read the plan as if you were watching the finished video. Check:
1. Does shot 1 hook in under 2 seconds?
2. Is every line of dialogue/VO something a real person would say? Flag any ad-speak or AI tells.
3. Do word counts fit the shot durations? Total length 15-30s?
4. Will any shot hit AI weak spots (hands with small objects, readable text, logos, crowds of faces)?
5. Is it specific to this brand and true to the concept's insight, with a clear payoff?
6. Cinematography: does shot 1 arrest the eye? Does every cut change shot size and angle? Is there depth, a named light source and motivated movement in each shot? Is any setting generic or sterile? A visually boring plan cannot score above 6.
7. COLD VIEWER TEST: imagine a stranger who has never heard of this brand watches once with sound. Write the one sentence they would repeat to a friend ("it's a ___ that ___"). If they could not say what is being sold and what it does about the problem in the hook, the script fails: score at most 5 and say exactly which line must change.
8. Does it follow the arc hook → tension → turn (product named, what it does stated plainly) → proof → payoff that closes the hook's loop?
8b. Pace and tone: any slow or filler line? First line 6 words or fewer? Is the tone positive with the product as the hero, ending on desire? Cynical or flat endings score at most 6.
9. Finally ask yourself: "What makes this script so obviously AI generated?" Name any remaining tells (same-length sentences, punchy kickers, rhetorical questions answered at once, "not X but Y", generic positive endings) and put the fixes in "fixes".
${lint.length ? `AUTOMATIC WRITING LINT FOUND (each must be fixed):\n- ${lint.join("\n- ")}\n` : ""}
Score 1-10 (5 = forgettable average ad, 7 = solid work you'd ship, 8 = genuinely scroll-stopping, 9+ = award-level). pass = score >= ${BUDGET.passScore}. Keep problems to the 3-5 that matter most.
Return JSON: {"cold_viewer_takeaway":"the sentence a stranger would repeat", "makes_sense":true, "score":0, "pass":true, "problems":["..."], "fixes":"concrete rewrite instructions"}`;
  return chatJSON<PlanVerdict>({ model: MODELS.brain, system: "You are a ruthless ad editor who has cut thousands of short-form spots.", user: prompt, temperature: 0.2, maxTokens: 5000, label: "judge:plan" });
}

function sanitize(p: Plan, r: Research): Plan {
  p.aspect = "9:16";
  if (!ELEVEN_VOICES.includes(p.narrator_voice)) p.narrator_voice = "George";
  // Voice must match the person: a man never gets a woman's voice (run 8 bug).
  const usedVoices = new Set<string>();
  for (const c of p.cast ?? []) {
    const d = ` ${c.description} ${c.name} `.toLowerCase();
    const female = /\b(she|her|woman|women|female|girl|mum|mom|lady|mother|wife)\b/.test(d);
    const male = /\b(he|him|his|man|men|male|boy|guy|dad|father|husband|bloke)\b/.test(d);
    const pool = female && !male ? FEMALE_VOICES : male && !female ? MALE_VOICES : ELEVEN_VOICES;
    if (!c.voice || !pool.includes(c.voice) || usedVoices.has(c.voice)) c.voice = pool.find((v) => !usedVoices.has(v)) ?? pool[0];
    usedVoices.add(c.voice);
  }
  if (!LOOKS.some((l) => l.id === p.look_id)) p.look_id = "portra_daylight";
  let motionShots = 0;
  const productPool = r.images.map((im, k) => (im.kind === "product" ? k : -1)).filter((k) => k >= 0);
  const usedImages = new Set<number>();
  p.shots = (p.shots ?? []).slice(0, 8).map((s, i) => {
    if (s.type === "talking" || s.type === "reaction" || s.type === "broll") {
      motionShots++;
      // Over budget: a broll beat becomes a code-animated product/still shot.
      if (motionShots > BUDGET.maxMotionShots && s.type === "broll") {
        s.type = "product";
        s.motion ??= "push-in";
      }
    }
    s.id = `s${i + 1}`;
    if (s.type === "talking") s.duration_s = s.duration_s <= 4 ? 4 : s.duration_s <= 6 ? 6 : 8;
    else if (s.type === "reaction") s.duration_s = Math.max(2, Math.min(8, Number(s.duration_s) || 4));
    else s.duration_s = Math.max(1, Math.min(s.type === "type" ? 4 : 8, Number(s.duration_s) || 3));
    // PRODUCT RULE, enforced: the product on screen is always one of the real research images.
    if (s.type === "product") {
      const pool = productPool.length ? productPool : r.images.map((_, k) => k);
      if (pool.length) {
        s.uses_product_photo = true;
        const fresh = pool.filter((k) => !usedImages.has(k));
        if (s.product_image_index == null || !pool.includes(s.product_image_index) || (usedImages.has(s.product_image_index) && fresh.length)) {
          s.product_image_index = (fresh.length ? fresh : pool)[0];
        }
        usedImages.add(s.product_image_index!);
      } else if (!r.site_screenshots?.length) {
        // No real imagery at all: never let a model draw the product. Say it in type instead.
        s.type = "type";
        s.on_screen_text = s.on_screen_text || r.brand;
        s.uses_product_photo = false;
      }
    } else {
      s.uses_product_photo = false; // talking/reaction/broll never carry the product (models draw it wrong)
    }
    return s;
  });
  return p;
}

export async function plan(brief: Brief, r: Research, c: Concept, trace: Trace, deadline: number, onDraft?: (p: Plan) => void): Promise<{ plan: Plan; verdicts: PlanVerdict[] }> {
  const verdicts: PlanVerdict[] = [];
  let fixes = "";
  let best: { p: Plan; score: number } | null = null;
  let prev: Plan | null = null;
  for (let round = 1; round <= BUDGET.planRounds; round++) {
    const p = await trace.step(`write-plan-round-${round}`, { phase: "plan", model: MODELS.brain, inputs: { concept: c.title, fixes } }, async () => {
      let draft = await writePlan(brief, r, c, fixes, prev);
      const check = PlanZ.safeParse(draft);
      if (!check.success) {
        const issues = check.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
        note(`plan failed schema check (${issues}); asking for a fix`);
        draft = await chatJSON<Plan>({ model: MODELS.fast, user: `Fix this production plan JSON so it satisfies these problems, changing nothing else: ${issues}\n\n${JSON.stringify(draft)}`, temperature: 0, maxTokens: 12000, label: "plan:schema-fix" });
      }
      const ok = PlanZ.safeParse(draft);
      return sanitize((ok.success ? ok.data : draft) as Plan, r);
    });
    if (round === 1) onDraft?.(p); // lets image work start while the judge reads the plan
    const v = await trace.step(`judge-plan-round-${round}`, { phase: "judge", model: MODELS.brain }, () => judgePlan(brief, r, c, p));
    verdicts.push(v);
    note(`plan round ${round}: score ${v.score} pass=${v.pass}`);
    if (!best || v.score > best.score) best = { p, score: v.score };
    if (v.makes_sense === false) {
      v.score = Math.min(v.score, 5);
      note(`cold viewer test failed: "${v.cold_viewer_takeaway}"`);
    }
    if ((v.pass || v.score >= BUDGET.redoBelow) && v.makes_sense !== false) break;
    if (Date.now() > deadline - 9 * 60_000) break;
    prev = p;
    fixes = v.fixes + "\n" + v.problems.map((x) => `- ${x}`).join("\n");
  }
  return { plan: best!.p, verdicts };
}

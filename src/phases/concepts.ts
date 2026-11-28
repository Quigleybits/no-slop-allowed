import { Trace, note } from "../lib/trace.ts";
import { chatJSON } from "../lib/llm.ts";
import { MODELS, BUDGET } from "../config.ts";
import { FORMATS, type Format } from "../formats.ts";
import type { Brief, Research } from "./research.ts";

export type Concept = {
  format: string;
  title: string;
  logline: string;
  hook: string; // exactly what happens / is said in the first 2 seconds
  audience_segment: string;
  insight: string; // the specific truth it's built on
  beats: string[];
  why_it_works: string;
  round: number;
};

export type Verdict = {
  scores: { title: string; attention: number; insight: number; brand_fit: number; originality: number; feasibility: number; overall: number; critique: string }[];
  winner: string;
  pass: boolean;
  notes_for_writers: string;
};

const TOOLKIT = `PRODUCTION TOOLKIT (what our pipeline can actually make, 9:16, 15-30s total, 4-7 shots):
- "talking": a person on camera speaking a line with lip-synced audio (4, 6 or 8s per shot). Same creator can appear across shots. Great for UGC, interviews, testimonials.
- "broll": a generated cinematic or phone-shot clip of a scene, 3-8s, silent (music/voiceover goes over it).
- "product": the REAL product (from brand photos) animated with camera motion, 3-6s.
- "type": a code-rendered typography card in brand colours, pixel-sharp text, 1-4s.
Plus: voiceover lines (any voice), a generated music bed, burned-in captions, an end card with the brand.
LIMITS: AI video struggles with hands manipulating small objects, readable text on products, and exact logos. Avoid shots that depend on these. Never show the product with invented text or logos.`;

function brandContext(brief: Brief, r: Research) {
  return `BRIEF: ${brief.raw}

BRAND SHEET:
${JSON.stringify({ ...r, images: r.images.map((i) => `${i.kind}: ${i.description}`), logo: r.logo?.description ?? null }, null, 1)}`;
}

async function writeConcepts(fs_: Format[], brief: Brief, r: Research, history: string[], feedback: string, round: number): Promise<Concept[]> {
  const prompt = `${brandContext(brief, r)}

${TOOLKIT}

FORMATS: write exactly one concept for EACH of these ${fs_.length} formats. Make them genuinely different from each other (different insight, different audience segment, different hook).
${fs_.map((f, i) => `${i + 1}. id="${f.id}" ${f.name}: ${f.pitch} What makes it good: ${f.craft} Allowed shot types: ${f.shots.join(", ")}`).join("\n")}

${history.length ? `ALREADY MADE FOR THIS BRIEF IN EARLIER RUNS (do something clearly different):\n- ${history.join("\n- ")}\n` : ""}${feedback ? `JUDGE FEEDBACK FROM THE LAST ROUND (fix these):\n${feedback}\n` : ""}
Each concept is a 15-30s vertical video a real person would stop scrolling for.
Rules: build each on one specific insight from the brand sheet (a truth, a customer phrase, an objection). Avoid every category cliché listed. No generic hype words (game-changer, elevate, unleash, obsessed, revolutionary). The hook must work with sound off AND on.

Return JSON: {"concepts":[{"format":"<format id>", "title":"short, no quote marks", "logline":"one sentence", "hook":"exactly what we see and hear in the first 2 seconds", "audience_segment":"", "insight":"", "beats":["4-7 short beats, one per shot, each naming its shot type"], "why_it_works":"one sentence"}]}`;
  const out = await chatJSON<{ concepts: Omit<Concept, "round">[] }>({ model: MODELS.brain, user: prompt, temperature: 1, maxTokens: 8000, label: `concepts:r${round}` });
  return (out.concepts ?? []).map((c) => ({ ...c, format: fs_.some((f) => f.id === c.format) ? c.format : fs_[0].id, round }));
}

async function judgeConcepts(concepts: Concept[], brief: Brief, r: Research, history: string[]): Promise<Verdict> {
  const prompt = `${brandContext(brief, r)}

${TOOLKIT}

${history.length ? `PREVIOUS RUNS FOR THIS BRIEF:\n- ${history.join("\n- ")}\n` : ""}
CANDIDATE CONCEPTS:
${concepts.map((c, i) => `[${i + 1}] ${JSON.stringify(c)}`).join("\n\n")}

You are the internal creative judge. Your job is to stop slop from being made. Score each concept 1-10 (calibration: 5 = forgettable average ad, 7 = solid work a good agency would ship, 8 = genuinely scroll-stopping, 9+ = award-level) on:
- attention: would the first 2 seconds stop a scroll on TikTok/Reels?
- insight: is it built on something specific and true about THIS product/audience, or could it be any brand?
- brand_fit: does it feel like this brand at its best?
- originality: unlike the category clichés and unlike previous runs?
- feasibility: can our toolkit make it look good, avoiding AI weak spots (hands with small objects, product text, logos)?
overall = weighted (attention 30%, insight 25%, originality 20%, feasibility 15%, brand_fit 10%).
Tie-break: a believable person talking to camera is the most captivating format in a feed. When a talking-head concept is within 0.5 of the top score, pick it.
Pick a winner. pass = true only if the winner's overall >= ${BUDGET.passScore} and you'd genuinely be proud to ship it.
If pass is false, write concrete notes_for_writers: what to push, what to cut.

Return JSON: {"scores":[{"title":"","attention":0,"insight":0,"brand_fit":0,"originality":0,"feasibility":0,"overall":0,"critique":"one or two sharp sentences"}], "winner":"exact title", "pass":true, "notes_for_writers":""}`;
  return chatJSON<Verdict>({
    model: MODELS.brain,
    system: "You are a famously demanding creative director at a top agency, and an expert in what captures human attention in short-form video. You reward specificity and surprise and punish anything generic.",
    user: prompt,
    temperature: 0.3,
    maxTokens: 6000,
    label: "judge:concepts",
  });
}

export async function concepts(
  brief: Brief,
  r: Research,
  trace: Trace,
  opts: { history: { format: string; title: string }[]; rnd: () => number; deadline: number },
): Promise<{ winner: Concept; all: Concept[]; verdicts: Verdict[] }> {
  const historyLines = opts.history.map((h) => `${h.format}: ${h.title}`);
  const recent = opts.history.slice(-3).map((h) => h.format);

  // Always include one creator-led format, then fill with others. Fresh formats first.
  const shuffle = <T,>(a: T[]) => a.map((x) => [opts.rnd(), x] as const).sort((p, q) => p[0] - q[0]).map((p) => p[1]);
  // A real-feeling person talking to camera is the most captivating thing in a feed, so every run pitches
  // at least two talking-head formats; silent UGC and the rest compete for the remaining slots.
  const talkers = shuffle(FORMATS.filter((f) => f.shots.includes("talking") && !recent.includes(f.id)));
  const talkersAny = talkers.length >= 2 ? talkers : shuffle(FORMATS.filter((f) => f.shots.includes("talking")));
  const others = shuffle(FORMATS.filter((f) => !f.shots.includes("talking") && !recent.includes(f.id)));
  let picked = [talkersAny[0], talkersAny[1], ...others.slice(0, 2)].filter(Boolean).slice(0, 4) as Format[];
  if (picked.length < 3) picked = shuffle(FORMATS).slice(0, 4);
  const forced = FORMATS.find((f) => f.id === process.env.FORMAT);
  if (forced) picked = [forced]; // FORMAT=<id> pins the format (testing, or a client who wants one format)

  const all: Concept[] = [];
  const verdicts: Verdict[] = [];
  let feedback = "";
  let pool = picked;

  for (let round = 1; round <= BUDGET.conceptRounds; round++) {
    const batch = await trace.step(`write-concepts-round-${round}`, { phase: "concepts", model: MODELS.brain, inputs: { formats: pool.map((f) => f.id), feedback } }, async () => {
      return writeConcepts(pool, brief, r, historyLines, feedback, round);
    });
    all.push(...batch);

    const v = await trace.step(`judge-concepts-round-${round}`, { phase: "judge", model: MODELS.brain, inputs: { candidates: all.map((c) => c.title) } }, () =>
      judgeConcepts(all, brief, r, historyLines),
    );
    verdicts.push(v);
    note(`round ${round}: winner "${v.winner}" pass=${v.pass} (${v.scores.map((s) => `${s.title}: ${s.overall}`).join(" | ")})`);
    const top = Math.max(...v.scores.map((x) => x.overall));
    if (v.pass || top >= BUDGET.redoBelow || round === BUDGET.conceptRounds || Date.now() > opts.deadline - 10 * 60_000) break;
    note(`best concept ${top} < ${BUDGET.redoBelow}: another round`);

    // Loop: rewrite the top two formats with the judge's notes.
    feedback = v.notes_for_writers + "\n" + v.scores.map((s) => `- ${s.title}: ${s.critique}`).join("\n");
    const ranked = [...v.scores].sort((a, b) => b.overall - a.overall).map((s) => all.find((c) => c.title === s.title)?.format);
    pool = [...new Set(ranked)].slice(0, 2).map((id) => FORMATS.find((f) => f.id === id)!).filter(Boolean);
  }

  const last = verdicts[verdicts.length - 1];
  const best = [...last.scores].sort((a, b) => b.overall - a.overall)[0];
  const winner = all.find((c) => c.title === last.winner) ?? all.find((c) => c.title === best?.title) ?? all[0];
  return { winner, all, verdicts };
}

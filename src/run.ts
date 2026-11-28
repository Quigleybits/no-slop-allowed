// Brief in, finished video + traces.json out. No interactive steps.
//   node src/run.ts briefs/01-ep-133.md [--out outputs] [--seed 42]
import fs from "node:fs";
import path from "node:path";
import { Trace, log, withLogPrefix, note } from "./lib/trace.ts";
import { MODELS, FAL, BUDGET } from "./config.ts";
import { parseBrief, research } from "./phases/research.ts";
import { concepts } from "./phases/concepts.ts";
import { plan as makePlan } from "./phases/plan.ts";
import { generate, generateShot } from "./phases/generate.ts";
import * as lookMod from "./phases/look.ts";
import { assemble } from "./phases/assemble.ts";

// Remotion compositor is the primary path; ffmpeg assembly is the safety net.
async function cut(plan: any, assets: any, r: any, trace: Trace, workDir: string, out: string) {
  if (process.env.NO_REMOTION !== "1") {
    try {
      const { compose } = await import("./phases/compose.ts");
      return await compose(plan, assets, r, trace, workDir, out);
    } catch (e: any) {
      note(`remotion compose failed, using ffmpeg: ${String(e?.message ?? e).slice(0, 300)}`);
    }
  }
  return assemble(plan, assets, r, trace, workDir, out);
}
import { review, type Review } from "./phases/review.ts";

// Small seeded PRNG so format sampling is reproducible from the trace.
function mulberry32(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type RunResult = { brief: string; ok: boolean; video?: string; trace: string; score?: number | null; error?: string };

/** Accept a brief file OR a plain-text prompt ("promote Liquid Death's new seltzer, https://...") */
function briefFromInput(input: string): string {
  if (fs.existsSync(input)) return input;
  const url = input.match(/https?:\/\/\S+/)?.[0];
  const words = input.replace(/https?:\/\/\S+/g, "").trim();
  const slug = "prompt-" + words.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
  const file = path.resolve("briefs", "prompts", `${slug}.md`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `# ${words.split(/[.,\n]/)[0].slice(0, 80)}\n\n${url ? `URL: ${url}\n\n` : ""}${words}\n`);
  return file;
}

export function runBrief(input: string, opts: { outRoot?: string; seed?: number } = {}): Promise<RunResult> {
  const briefPath = briefFromInput(input);
  const brief = parseBrief(briefPath);
  return withLogPrefix(`[${brief.slug}] `, () => runInner(brief, briefPath, opts));
}

async function runInner(brief: ReturnType<typeof parseBrief>, briefPath: string, opts: { outRoot?: string; seed?: number }): Promise<RunResult> {
const outRoot = path.resolve(opts.outRoot ?? "outputs");
const seed = opts.seed ?? (Date.now() + Math.floor(Math.random() * 1e6)) % 1e9;
const runId = `${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}-${seed.toString(36).slice(-4)}`;
const briefDir = path.join(outRoot, brief.slug);
const workDir = path.join(briefDir, "runs", runId);
fs.mkdirSync(workDir, { recursive: true });

const historyFile = path.join(outRoot, "history.json");
const history: Record<string, { run_id: string; format: string; title: string; story?: string }[]> = fs.existsSync(historyFile) ? JSON.parse(fs.readFileSync(historyFile, "utf8")) : {};
const past = history[brief.slug] ?? [];

// Register the run so the live viewer (viewer/index.html) can find it.
const indexFile = path.join(outRoot, "runs-index.json");
const idx = fs.existsSync(indexFile) ? JSON.parse(fs.readFileSync(indexFile, "utf8")) : [];
idx.unshift({ slug: brief.slug, title: brief.title, run_id: runId, trace: path.relative(path.dirname(outRoot), path.join(workDir, "traces.json")), started: new Date().toISOString() });
fs.writeFileSync(indexFile, JSON.stringify(idx.slice(0, 50), null, 2));

const started = Date.now();
const deadline = started + BUDGET.runMinutes * 60_000;
const trace = new Trace(path.join(workDir, "traces.json"), {
  brief: path.relative(process.cwd(), path.resolve(briefPath)),
  run_id: runId,
  seed,
  models: { llm: MODELS, fal: FAL },
  budget: BUDGET,
  pipeline: ["research", "concepts (write N formats → judge → loop)", "plan (write → judge → loop)", "generate (options → vision pick → animate → QC)", "assemble", "final review (watch video → redo weakest shot → keep the better cut)"],
});

try {
  // Opt-in baseline (BASELINE=1), ported from Aidey's harness: one raw text-to-video straight from the brief,
  // "the default output every run must beat", saved next to ours for a side-by-side.
  const baselineP =
    process.env.BASELINE === "1"
      ? trace
          .step("baseline-one-shot", { phase: "generate", model: "bytedance/seedance-2.5/flash/text-to-video" }, async (s) => {
            const { falRun, mediaUrl, download } = await import("./lib/fal.ts");
            const d = await falRun("bytedance/seedance-2.5/flash/text-to-video", { prompt: `A promotional video for this brief:\n\n${brief.raw.slice(0, 1500)}`, aspect_ratio: "9:16", duration: "10", resolution: "720p", generate_audio: true }, { timeoutMs: 300_000, retries: 0 });
            const file = await download(mediaUrl(d), path.join(workDir, "baseline.mp4"));
            s.outputs = { file };
            return file;
          })
          .catch(() => null)
      : Promise.resolve(null);

  // Warm local models (whisper, rembg) while research runs; cheap when already cached.
  import("./lib/pytools.ts").then((m) => m.warmTools()).catch(() => {});
  const r = await research(brief, trace, workDir);
  const c = await concepts(brief, r, trace, { history: past, rnd: mulberry32(seed), deadline });
  trace.set("concepts", { story: c.story, candidates: c.all, verdicts: c.verdicts, chosen: c.winner.title });
  log(`concept: [${c.winner.format}] ${c.winner.title}`);

  let early: { lookId: string; look: Promise<any> } | undefined;
  const p = await makePlan(brief, r, c.winner, trace, deadline, (draft) => {
    const { lookFrame } = lookMod;
    early = { lookId: draft.look_id, look: lookFrame(draft, r, trace, path.join(workDir, "assets")) };
  });
  fs.writeFileSync(path.join(workDir, "plan.json"), JSON.stringify(p.plan, null, 2));
  trace.set("plan", { final: p.plan, verdicts: p.verdicts });

  const { assets, castRefs } = await generate(p.plan, r, trace, workDir, deadline, early);
  const v1 = path.join(workDir, "cut-1.mp4");
  await cut(p.plan, assets, r, trace, workDir, v1);
  const cuts: { file: string; review: Review | null }[] = [{ file: v1, review: null }];
  cuts[0].review = await review(v1, p.plan, c.winner, trace, "cut-1").catch(() => null);

  // Loop: if the watcher flags a weak shot and there's time, regenerate just that shot and recut.
  const rv = cuts[0].review;
  const weak = rv?.weakest_shot ? assets.shots.find((s) => s.shot.id === rv.weakest_shot && s.shot.type !== "type") : undefined;
  const timeLeft = deadline - Date.now();
  if (rv && rv.score < 8 && weak && timeLeft > 5 * 60_000) {
    note(`redoing ${weak.shot.id}: ${rv.fix}`);
    const before = { ...weak };
    await generateShot(weak, p.plan, r, path.join(workDir, "assets"), castRefs, trace, deadline, rv.fix || "Make it more natural and believable.");
    const v2 = path.join(workDir, "cut-2.mp4");
    try {
      await cut(p.plan, assets, r, trace, workDir, v2);
      cuts.push({ file: v2, review: await review(v2, p.plan, c.winner, trace, "cut-2").catch(() => null) });
    } catch (e: any) {
      Object.assign(weak, before);
      note(`recut failed: ${e.message}`);
    }
  } else {
    note(`no redo: score ${rv?.score ?? "n/a"}, weakest ${rv?.weakest_shot ?? "none"}, ${Math.round(timeLeft / 1000)}s left`);
  }

  let chosen = cuts.reduce((a, b) => ((b.review?.score ?? 0) > (a.review?.score ?? 0) ? b : a));
  if (cuts.length === 2) {
    // Pairwise A/B between the two cuts (both orders; cut 2 must win both), ported from Aidey's harness.
    try {
      const { upload } = await import("./lib/fal.ts");
      const { pairwise } = await import("./lib/pairwise.ts");
      const [u1, u2] = await Promise.all([upload(cuts[0].file), upload(cuts[1].file)]);
      const pw = await trace.step("pairwise-final-cut", { phase: "judge", model: MODELS.video }, () =>
        pairwise("video", u1, u2, `Two cuts of the same ad for ${brief.title}. Judge as a viewer scrolling TikTok and as a strict creative director: hook, believability (lip sync, faces, hands), craft, and whether the product shines.`, "final-cut"),
      );
      chosen = pw.winner === u2 ? cuts[1] : cuts[0];
    } catch (e: any) {
      note(`pairwise final-cut failed (${e.message}); using review scores`);
    }
  }
  const finalFile = path.join(workDir, "final.mp4");
  fs.copyFileSync(chosen.file, finalFile);
  for (const cut of cuts) fs.rmSync(cut.file, { force: true });
  // Disk is tight on this machine: drop the edit's big intermediates (props.json is kept for the trace).
  for (const f of ["silent.mp4", "mix.m4a", "joined.mp4"]) fs.rmSync(path.join(workDir, "edit", f), { force: true });

  // Latest run is mirrored at outputs/<slug>/final.mp4 + traces.json for the submission.
  const baseline = await baselineP;
  if (baseline) fs.copyFileSync(baseline, path.join(briefDir, "baseline.mp4"));
  trace.finish({
    baseline_video: baseline ? path.relative(process.cwd(), baseline) : undefined,
    output_video: path.relative(process.cwd(), path.join(briefDir, "final.mp4")),
    run_video: path.relative(process.cwd(), finalFile),
    chosen_cut: path.basename(chosen.file),
    reviews: cuts.map((x) => ({ cut: path.basename(x.file), ...x.review })),
    duration_s: Math.round((Date.now() - started) / 1000),
  });
  fs.copyFileSync(finalFile, path.join(briefDir, "final.mp4"));
  // Ready-to-post notes: caption + which trending sound to add in-app.
  const post = `# ${brief.title}: post notes\n\n**Video:** final.mp4 (1080×1920)\n\n**Caption:** ${p.plan.post?.caption ?? ""}\n\n**Sound:** ${p.plan.post?.sound_suggestion ?? ""}\n\n**Trending sound styles found in research:**\n${(r.trending_sounds ?? []).map((x) => `- ${x}`).join("\n")}\n`;
  fs.writeFileSync(path.join(briefDir, "post.md"), post);
  fs.writeFileSync(path.join(workDir, "post.md"), post);
  fs.copyFileSync(trace.file, path.join(briefDir, "traces.json"));

  history[brief.slug] = [...past, { run_id: runId, format: c.winner.format, title: c.winner.title, story: c.story?.why }];
  const fresh = fs.existsSync(historyFile) ? JSON.parse(fs.readFileSync(historyFile, "utf8")) : {};
  fs.writeFileSync(historyFile, JSON.stringify({ ...fresh, [brief.slug]: history[brief.slug] }, null, 2));
  log(`done in ${Math.round((Date.now() - started) / 1000)}s → ${path.join(briefDir, "final.mp4")} (review ${chosen.review?.score ?? "n/a"})`);
  return { brief: briefPath, ok: true, video: path.join(briefDir, "final.mp4"), trace: path.join(briefDir, "traces.json"), score: chosen.review?.score ?? null };
} catch (e: any) {
  trace.finish({ error: String(e?.stack ?? e), duration_s: Math.round((Date.now() - started) / 1000) });
  log(`FAILED: ${e?.message ?? e}`);
  return { brief: briefPath, ok: false, trace: trace.file, error: String(e?.message ?? e) };
}
}

// CLI
if (import.meta.filename === path.resolve(process.argv[1] ?? "")) {
  const args = process.argv.slice(2);
  const briefPath = args.find((a) => !a.startsWith("--"));
  if (!briefPath) {
    console.error('usage: node src/run.ts <brief.md | "free-text prompt with optional URL"> [--out outputs] [--seed N]');
    process.exit(1);
  }
  const flag = (k: string) => {
    const i = args.indexOf(`--${k}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const res = await runBrief(briefPath, { outRoot: flag("out"), seed: flag("seed") ? Number(flag("seed")) : undefined });
  process.exit(res.ok ? 0 : 1);
}

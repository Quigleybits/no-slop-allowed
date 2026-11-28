// Run several briefs in parallel:
//   node src/batch.ts briefs/hidden-*.md [--out outputs]
// One fal key: all briefs run in ONE process so they share that key's slot queue.
// Two keys (FAL_KEY + FAL_KEY_2 in .env): briefs are split across keys, one child process per key,
// which doubles the fal slots (each account runs 2 jobs at a time).
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { runBrief, type RunResult } from "./run.ts";

const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
const outRoot = outIdx >= 0 ? args[outIdx + 1] : undefined;
const briefs = args.filter((a, i) => !a.startsWith("--") && !(outIdx >= 0 && i === outIdx + 1));
if (!briefs.length) {
  console.error("usage: node src/batch.ts <brief.md> [more.md ...] [--out outputs]");
  process.exit(1);
}
// An unexpanded glob (no briefs/hidden-*.md saved yet) must not be treated as a plain-text prompt.
const missing = briefs.filter((b) => /[*?]/.test(b) || (/\.md$/i.test(b) && !fs.existsSync(b)));
if (missing.length) {
  console.error(`no such brief file(s): ${missing.join(", ")}. Save the hidden briefs as briefs/hidden-1.md, briefs/hidden-2.md, …`);
  process.exit(1);
}
const t0 = Date.now();
const keys = [process.env.FAL_KEY, process.env.FAL_KEY_2].filter((k): k is string => !!k && k.startsWith("fal_"));

if (process.env.BATCH_CHILD) console.log(`batch child: ${briefs.length} brief(s) on fal key …${(process.env.FAL_KEY ?? "").slice(-4)}: ${briefs.join(", ")}`);
if (process.env.BATCH_CHILD && process.env.BATCH_DRY === "1") process.exit(0); // dry run: check the split, generate nothing
let results: RunResult[];
if (!process.env.BATCH_CHILD && keys.length > 1 && briefs.length > 1) {
  const groups = keys.map((_, k) => briefs.filter((_, i) => i % keys.length === k)).filter((g) => g.length);
  console.log(`splitting ${briefs.length} briefs across ${groups.length} fal keys (${groups.map((g) => g.length).join(" + ")})`);
  await Promise.all(
    groups.map(
      (group, k) =>
        new Promise<void>((resolve) => {
          const p = spawn(process.execPath, ["src/batch.ts", ...group, ...(outRoot ? ["--out", outRoot] : [])], {
            env: { ...process.env, FAL_KEY: keys[k], FAL_KEY_2: "", BATCH_CHILD: "1", FILL_SUBMISSION: "0" },
            stdio: "inherit",
          });
          p.on("exit", () => resolve());
        }),
    ),
  );
  // Collect each brief's result from its outputs (latest run written after this batch started).
  const root = path.resolve(outRoot ?? "outputs");
  results = briefs.map((b) => {
    const slug = path.basename(b, path.extname(b));
    const video = path.join(root, slug, "final.mp4");
    const trace = path.join(root, slug, "traces.json");
    const ok = fs.existsSync(video) && fs.statSync(video).mtimeMs >= t0;
    let score: number | null = null;
    try {
      score = (JSON.parse(fs.readFileSync(trace, "utf8")).reviews ?? []).map((r: any) => r.score).filter(Boolean).pop() ?? null;
    } catch {}
    return { brief: b, ok, video: ok ? video : undefined, trace, score, error: ok ? undefined : "no new final.mp4" };
  });
} else {
  // Stagger starts slightly so research calls don't all hit the queue at the same instant.
  results = await Promise.all(briefs.map((b, i) => new Promise((r) => setTimeout(r, i * 4000)).then(() => runBrief(b, { outRoot }))));
}

console.log(`\nbatch finished in ${Math.round((Date.now() - t0) / 1000)}s`);
for (const r of results) console.log(`${r.ok ? "✓" : "✗"} ${r.brief} ${r.ok ? `→ ${r.video} (review ${r.score ?? "n/a"})` : r.error}`);

// Fill the SUBMISSION.md outputs table (hidden-brief runs) so the last minutes are mechanical.
if (process.env.FILL_SUBMISSION !== "0" && briefs.some((b) => /hidden/i.test(b))) {
  const rel = (p?: string) => (p ? path.relative(process.cwd(), p) : "");
  const rows = results.map((r) => {
    let size = "";
    try {
      size = r.video ? ` (${(fs.statSync(r.video).size / 1e6).toFixed(1)} MB, ${Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", r.video]).toString()).toFixed(1)}s)` : "";
    } catch {}
    return `| ${path.basename(r.brief, ".md")} | ${r.ok ? `[${rel(r.video)}](${rel(r.video)})${size}` : `failed: ${r.error}`} | [${rel(r.trace)}](${rel(r.trace)}) |`;
  });
  const sub = fs.readFileSync("SUBMISSION.md", "utf8");
  const table = `| Brief | Final video | Trace |\n|---|---|---|\n${rows.join("\n")}\n`;
  const next = sub.replace(/\| Brief \| Final video \| Trace \|\n\|---\|---\|---\|\n(?:\|.*\|\n?)*/, table);
  fs.writeFileSync("SUBMISSION.md", next);
  console.log("SUBMISSION.md outputs table updated");
}
process.exit(results.every((r) => r.ok) ? 0 : 1);

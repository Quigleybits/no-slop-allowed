// Run several briefs in parallel in ONE process, so they share the fal/LLM concurrency queues:
//   node src/batch.ts briefs/hidden-*.md [--out outputs]
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { runBrief } from "./run.ts";

const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
const outRoot = outIdx >= 0 ? args[outIdx + 1] : undefined;
const briefs = args.filter((a, i) => !a.startsWith("--") && !(outIdx >= 0 && i === outIdx + 1));
if (!briefs.length) {
  console.error("usage: node src/batch.ts <brief.md> [more.md ...] [--out outputs]");
  process.exit(1);
}
const t0 = Date.now();
// Stagger starts slightly so research calls don't all hit the LLM queue at the same instant.
const results = await Promise.all(briefs.map((b, i) => new Promise((r) => setTimeout(r, i * 4000)).then(() => runBrief(b, { outRoot }))));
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

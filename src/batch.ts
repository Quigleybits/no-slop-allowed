// Run several briefs in parallel in ONE process, so they share the fal/LLM concurrency queues:
//   node src/batch.ts briefs/hidden-*.md [--out outputs]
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
process.exit(results.every((r) => r.ok) ? 0 : 1);

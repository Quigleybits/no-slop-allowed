// Resume a run from its saved plan: regenerate the shots and cut, on whichever fal key this process has.
// Used when a run's key is congested: research, concepts and plan are reused; only generation + edit re-run.
//   FAL_KEY=… node src/resume.ts outputs/<slug>/runs/<run-id>
import fs from "node:fs";
import path from "node:path";
import { Trace, log, withLogPrefix } from "./lib/trace.ts";
import { generate } from "./phases/generate.ts";
import { compose } from "./phases/compose.ts";
import { assemble } from "./phases/assemble.ts";

const src = path.resolve(process.argv[2] ?? "");
if (!fs.existsSync(path.join(src, "plan.json"))) {
  console.error("usage: node src/resume.ts <run dir with plan.json + research.json>");
  process.exit(1);
}
const slugDir = path.resolve(src, "..", "..");
const slug = path.basename(slugDir);
const workDir = `${src.replace(/\/$/, "")}-resumed`;
fs.mkdirSync(workDir, { recursive: true });
const plan = JSON.parse(fs.readFileSync(path.join(src, "plan.json"), "utf8"));
const r = JSON.parse(fs.readFileSync(path.join(src, "research.json"), "utf8"));
fs.writeFileSync(path.join(workDir, "plan.json"), JSON.stringify(plan, null, 2));
fs.writeFileSync(path.join(workDir, "research.json"), JSON.stringify(r, null, 2));

// Carry the original trace (research, concepts, judges, plan) so the submitted trace is complete.
const orig = JSON.parse(fs.readFileSync(path.join(src, "traces.json"), "utf8"));
const trace = new Trace(path.join(workDir, "traces.json"), { ...orig, resumed_from: path.relative(process.cwd(), src), steps: undefined });
trace.data.steps = (orig.steps ?? []).filter((s: any) => s.phase !== "generate" && s.phase !== "look" && s.phase !== "assemble");
trace.save();

const deadline = Date.now() + Number(process.env.RUN_MINUTES ?? 8) * 60_000;
await withLogPrefix(`[${slug} resumed] `, async () => {
  const t0 = Date.now();
  const { assets } = await generate(plan, r, trace, workDir, deadline);
  const out = path.join(workDir, "final.mp4");
  try {
    await compose(plan, assets, r, trace, workDir, out);
  } catch (e: any) {
    log(`remotion failed (${String(e?.message ?? e).slice(0, 200)}), using ffmpeg`);
    await assemble(plan, assets, r, trace, workDir, out);
  }
  trace.finish({ run_video: path.relative(process.cwd(), out), output_video: path.relative(process.cwd(), path.join(slugDir, "final.mp4")), duration_s: Math.round((Date.now() - t0) / 1000) });
  // Don't clobber a final the original run may already have written: publish as final-resumed.mp4 too.
  fs.copyFileSync(out, path.join(slugDir, "final-resumed.mp4"));
  fs.copyFileSync(trace.file, path.join(slugDir, "traces-resumed.json"));
  log(`resumed run done in ${Math.round((Date.now() - t0) / 1000)}s → ${path.join(slugDir, "final-resumed.mp4")}`);
});
process.exit(0);

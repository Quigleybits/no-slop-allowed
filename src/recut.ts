// Re-edit a finished run with the current compositor, reusing every generated asset (costs nothing on fal).
//   node src/recut.ts outputs/04-granola/runs/<run-id> [--promote]
// --promote copies the recut over that run's final.mp4 and the brief's outputs/<slug>/final.mp4.
import fs from "node:fs";
import path from "node:path";
import { Trace, log } from "./lib/trace.ts";
import { probeDuration, type Assets, type ShotAssets } from "./phases/generate.ts";
import { compose } from "./phases/compose.ts";

const runDir = path.resolve(process.argv[2] ?? "");
if (!fs.existsSync(path.join(runDir, "plan.json"))) {
  console.error("usage: node src/recut.ts <run dir containing plan.json> [--promote]");
  process.exit(1);
}
const plan = JSON.parse(fs.readFileSync(path.join(runDir, "plan.json"), "utf8"));
const r = JSON.parse(fs.readFileSync(path.join(runDir, "research.json"), "utf8"));
const A = path.join(runDir, "assets");
const f = (n: string) => (fs.existsSync(path.join(A, n)) ? path.join(A, n) : undefined);

const shots: ShotAssets[] = plan.shots.map((shot: any) => {
  const sa: ShotAssets = { shot };
  const photo = shot.type === "product" && shot.uses_product_photo && shot.product_image_index != null ? r.images?.[shot.product_image_index] : undefined;
  if (photo?.local && fs.existsSync(photo.local)) {
    sa.keyframe = { url: photo.url, local: photo.local };
    sa.realPhoto = true;
  } else if (shot.type === "product" && r.site_screenshots?.[0] && fs.existsSync(r.site_screenshots[0])) {
    sa.keyframe = { url: "", local: r.site_screenshots[0] };
    sa.realPhoto = true;
  } else {
    const key = f(`${shot.id}-key.jpg`);
    if (key) sa.keyframe = { url: "", local: key };
  }
  const plate = f(`${shot.id}-plate-key.jpg`);
  if (plate) sa.plate = { url: "", local: plate };
  const clip = f(`${shot.id}-clip.mp4`);
  if (clip) sa.clip = { url: "", local: clip, hasAudio: shot.type === "talking" };
  else if (shot.type !== "type" && shot.type !== "product") sa.fallback = true;
  const vo = f(`${shot.id}-vo.mp3`);
  if (vo) sa.vo = { local: vo, duration: probeDuration(vo) };
  return sa;
});
const assets: Assets = { shots, music: f("music.mp3") ? { local: f("music.mp3")! } : undefined };

const trace = new Trace(path.join(runDir, "recut-trace.json"), { recut_of: runDir });
const out = path.join(runDir, "recut.mp4");
const t0 = Date.now();
await compose(plan, assets, r, trace, runDir, out);
log(`recut in ${Math.round((Date.now() - t0) / 1000)}s → ${out}`);
if (process.argv.includes("--promote")) {
  fs.copyFileSync(out, path.join(runDir, "final.mp4"));
  fs.copyFileSync(out, path.join(runDir, "..", "..", "final.mp4"));
  log("promoted to final.mp4");
}

// Remotion compositor: renders a silent 1080x1920 30fps mp4 from RenderProps.
// Runs under plain `node` (type stripping), so keep this file strip-only TS.
import { bundle } from "@remotion/bundler";
import { renderMedia, selectComposition, ensureBrowser } from "@remotion/renderer";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type RenderWord = { text: string; start: number; end: number }; // seconds, absolute timeline
export type RenderShot = {
  id: string;
  kind: "video" | "still" | "product" | "type";
  start: number;
  duration: number; // seconds
  src?: string; // file name relative to assetsDir (video for "video", image for "still"/"product")
  plate?: string; // generated background scene (no product) behind a product cutout
  cutout?: string; // optional transparent PNG of the product (relative to assetsDir), for "product"
  text?: string; // big text for "type" cards. Wrap one word in *asterisks* to pick the accent word.
  overlayText?: string;
  punchIn?: boolean; // talking clip: alternating punch-in jump cuts
  screen?: boolean; // software/UI product: show the real screenshot big and crisp (no cutout)
  overlayStyle?: "label" | "hook"; // hook = TikTok-native on-screen text from frame 1 (silent UGC) // short label shown on top of video/still/product shots
  motion?: "push-in" | "pull-out" | "pan-left" | "pan-right" | "parallax" | "drop";
  clipDurationSec?: number; // filled in by renderRemotion via ffprobe (video shots); used to freeze the last frame
};
export type RenderProps = {
  fps: 30;
  width: 1080;
  height: 1920;
  durationSec: number;
  brand: {
    name: string;
    line: string;
    cta: string;
    bg: string;
    fg: string;
    accent: string;
    fontFile?: string /* .ttf/.otf/.woff2 relative to assetsDir */;
    fontFamily?: string;
  };
  captions: { style: "tiktok" | "doc" | "minimal" | "none"; words: RenderWord[] };
  beats: number[];
  shots: RenderShot[];
  endCard: { start: number; duration: number };
  grain?: boolean;
  grade?: string; // CSS filter applied to every photographic shot (per-look colour grade)
  whips?: boolean; // whip-pan transitions on cuts that land on a beat
};

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENTRY = path.resolve(HERE, "../remotion/index.ts");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const COMPOSITION_ID = "Ad";

const bundleCache = new Map<string, Promise<string>>();

function getBundle(assetsDir: string): Promise<string> {
  const key = path.resolve(assetsDir);
  let p = bundleCache.get(key);
  if (!p) {
    p = bundle({ entryPoint: ENTRY, publicDir: key, webpackOverride: (c) => c });
    bundleCache.set(key, p);
    p.catch(() => bundleCache.delete(key));
  }
  return p;
}

function probeDuration(file: string): number | undefined {
  try {
    const out = execFileSync(
      "ffprobe",
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file],
      { encoding: "utf8" },
    );
    const d = parseFloat(out.trim());
    return Number.isFinite(d) && d > 0 ? d : undefined;
  } catch {
    return undefined;
  }
}

function prepareProps(props: RenderProps, assetsDir: string): RenderProps {
  const shots = props.shots.map((s) => {
    if (s.kind === "video" && s.src && s.clipDurationSec === undefined) {
      const f = path.join(assetsDir, s.src);
      if (!existsSync(f)) throw new Error(`render-remotion: missing video asset ${f}`);
      return { ...s, clipDurationSec: probeDuration(f) };
    }
    return s;
  });
  for (const s of shots) {
    for (const f of [s.kind !== "video" && s.kind !== "type" ? s.src : undefined, s.cutout]) {
      if (f && !existsSync(path.join(assetsDir, f))) throw new Error(`render-remotion: missing asset ${f} (shot ${s.id})`);
    }
  }
  return { ...props, shots };
}

async function renderWith(
  serveUrl: string,
  inputProps: Record<string, unknown>,
  outFile: string,
  browserExecutable: string | null,
): Promise<void> {
  const composition = await selectComposition({ serveUrl, id: COMPOSITION_ID, inputProps, browserExecutable });
  let lastPct = -10;
  await renderMedia({
    composition,
    serveUrl,
    codec: "h264",
    crf: 18,
    pixelFormat: "yuv420p",
    muted: true,
    concurrency: 6,
    outputLocation: outFile,
    inputProps,
    browserExecutable,
    timeoutInMilliseconds: 120000,
    onProgress: ({ progress }) => {
      const pct = Math.floor(progress * 100);
      if (pct >= lastPct + 10) {
        lastPct = pct;
        process.stderr.write(`[render-remotion] ${pct}%\n`);
      }
    },
  });
}

/** Renders a SILENT mp4 (audio is muxed later by ffmpeg). Returns outFile. */
export async function renderRemotion(props: RenderProps, assetsDir: string, outFile: string): Promise<string> {
  const absAssets = path.resolve(assetsDir);
  const absOut = path.resolve(outFile);
  mkdirSync(path.dirname(absOut), { recursive: true });
  const prepared = prepareProps(props, absAssets);
  const serveUrl = await getBundle(absAssets);
  const inputProps = prepared as unknown as Record<string, unknown>;
  try {
    if (existsSync(CHROME)) {
      try {
        await renderWith(serveUrl, inputProps, absOut, CHROME);
        return absOut;
      } catch (err) {
        process.stderr.write(`[render-remotion] system Chrome failed (${(err as Error).message}); falling back to Remotion's browser\n`);
      }
    }
    await ensureBrowser();
    await renderWith(serveUrl, inputProps, absOut, null);
    return absOut;
  } finally {
    // The bundle holds a COPY of the assets folder: drop it after every render so a redo (cut 2) re-bundles
    // the regenerated clips instead of rendering stale ones, and so temp bundles don't fill the disk.
    bundleCache.delete(absAssets);
    try {
      if (serveUrl && !/^https?:/.test(serveUrl)) rmSync(serveUrl, { recursive: true, force: true });
    } catch {}
  }
}

// CLI: node src/phases/render-remotion.ts props.json assetsDir out.mp4
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [propsFile, assetsDir, outFile] = process.argv.slice(2);
  if (!propsFile || !assetsDir || !outFile) {
    console.error("usage: node src/phases/render-remotion.ts props.json assetsDir out.mp4");
    process.exit(1);
  }
  const t0 = Date.now();
  const props = JSON.parse(readFileSync(propsFile, "utf8")) as RenderProps;
  renderRemotion(props, assetsDir, outFile).then(
    (out) => {
      console.log(`${out} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
      process.exit(0);
    },
    (err) => {
      console.error(err);
      process.exit(1);
    },
  );
}

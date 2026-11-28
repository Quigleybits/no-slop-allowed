// Local (on-device, free) analysis tools: word timestamps, beat grid, subject cutout.
// Each call shells out to a python script in <repo>/tools via `uv run`. None of these throw:
// a tool failure logs a warning and returns an empty result so the pipeline degrades gracefully.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const TOOLS = path.join(ROOT, "tools");
const LOCAL_BIN = path.join(os.homedir(), ".local", "bin");
const UV = process.env.UV_BIN || (fs.existsSync(path.join(LOCAL_BIN, "uv")) ? path.join(LOCAL_BIN, "uv") : "uv");
const TIMEOUT_MS = 3 * 60_000;

export type Word = { text: string; start: number; end: number };
export type Beats = { bpm: number; beats: number[]; onsets: number[] };

function runTool(script: string, args: string[], timeoutMs = TIMEOUT_MS): Promise<any> {
  return new Promise((resolve, reject) => {
    execFile(
      UV,
      ["run", "--quiet", "--project", TOOLS, "python", path.join(TOOLS, script), ...args],
      {
        cwd: TOOLS,
        timeout: timeoutMs,
        maxBuffer: 64 * 1024 * 1024,
        env: {
          ...process.env,
          PATH: `${LOCAL_BIN}${path.delimiter}${process.env.PATH ?? ""}`, // uv + ffmpeg live here
          HF_HUB_DISABLE_PROGRESS_BARS: "1",
          TQDM_DISABLE: "1",
        },
      },
      (err, stdout, stderr) => {
        if (err) {
          const tail = String(stderr || "").trim().split("\n").slice(-3).join(" | ");
          return reject(new Error(`${script} failed: ${err.message.split("\n")[0]}${tail ? ` :: ${tail}` : ""}`));
        }
        const line = String(stdout).trim().split("\n").pop() || "";
        try {
          resolve(JSON.parse(line));
        } catch {
          reject(new Error(`${script} printed non-JSON: ${line.slice(0, 200)}`));
        }
      },
    );
  });
}

function warn(what: string, e: unknown) {
  console.warn(`[pytools] ${what}: ${e instanceof Error ? e.message : String(e)}`);
}

/** Word-level timestamps in seconds (mlx-whisper small.en, faster-whisper fallback). Accepts audio or video. */
export async function transcribeWords(file: string): Promise<Word[]> {
  try {
    const out = await runTool("words.py", [path.resolve(file)]);
    return Array.isArray(out) ? out : [];
  } catch (e) {
    warn(`transcribeWords(${file})`, e);
    return [];
  }
}

/** Tempo, beat times and onset times in seconds (librosa). Accepts audio or video. */
export async function detectBeats(file: string): Promise<Beats> {
  try {
    const out = await runTool("beats.py", [path.resolve(file)]);
    return { bpm: Number(out?.bpm) || 0, beats: out?.beats ?? [], onsets: out?.onsets ?? [] };
  } catch (e) {
    warn(`detectBeats(${file})`, e);
    return { bpm: 0, beats: [], onsets: [] };
  }
}

/** Transparent PNG of the main subject, cropped to it with ~4% padding. Returns the PNG path, or null on failure. */
export async function cutout(imageIn: string, pngOut: string): Promise<string | null> {
  try {
    const out = await runTool("cutout.py", [path.resolve(imageIn), path.resolve(pngOut)]);
    return typeof out?.out === "string" && fs.existsSync(out.out) ? out.out : null;
  } catch (e) {
    warn(`cutout(${imageIn})`, e);
    return null;
  }
}

/** Installs the python env and pre-downloads the whisper + rembg models. Safe to call every run (fast when warm). */
export async function warmTools(): Promise<void> {
  try {
    const status = await runTool("warm.py", [], 10 * 60_000);
    const bad = Object.entries(status ?? {}).filter(([, v]) => String(v).startsWith("failed"));
    if (bad.length) warn("warmTools", new Error(JSON.stringify(Object.fromEntries(bad))));
  } catch (e) {
    warn("warmTools", e);
  }
}

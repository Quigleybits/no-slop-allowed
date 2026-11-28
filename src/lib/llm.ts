import { recordCall, note } from "./trace.ts";
import { falRun } from "./fal.ts";
import { falSlots, sleep, isConcurrencyError } from "./limit.ts";
import { MODELS } from "../config.ts";
import "./env.ts";
import { spawn } from "node:child_process";
import os from "node:os";
import { Limit } from "./limit.ts";

// Text-only LLM calls go through the local Claude Code CLI (your Claude subscription) when it's signed in,
// so they don't use one of fal's 2 account slots. Vision calls and any CLI failure fall back to fal.
const cliLimit = new Limit(Number(process.env.CLI_CONCURRENCY ?? 4));
let cliBroken = process.env.LLM_BACKEND === "fal";
function cliModel(model: string) {
  return /opus/.test(model) ? "opus" : /haiku/.test(model) ? "haiku" : "sonnet";
}
function claudeCli(model: string, system: string | undefined, user: string, timeoutMs = 240_000): Promise<string> {
  return cliLimit.run(
    () =>
      new Promise<string>((resolve, reject) => {
        const args = ["-p", "--model", cliModel(model), "--output-format", "json", "--no-session-persistence", "--tools", "", "--system-prompt", system ?? "You are a precise creative assistant. Follow the requested output format exactly."];
        const p = spawn(process.env.CLAUDE_BIN ?? "claude", args, { cwd: os.tmpdir(), stdio: ["pipe", "pipe", "pipe"] });
        let out = "";
        let err = "";
        const timer = setTimeout(() => (p.kill("SIGKILL"), reject(new Error("claude cli timeout"))), timeoutMs);
        p.stdout.on("data", (d) => (out += d));
        p.stderr.on("data", (d) => (err += d));
        p.on("error", (e) => (clearTimeout(timer), reject(e)));
        p.on("close", () => {
          clearTimeout(timer);
          try {
            const d = JSON.parse(out);
            if (d.is_error || !d.result) return reject(new Error(`claude cli: ${String(d.result ?? d.terminal_reason).slice(0, 200)}`));
            resolve(d.result);
          } catch {
            reject(new Error(`claude cli bad output: ${(out || err).slice(0, 200)}`));
          }
        });
        p.stdin.on("error", () => {}); // CLI exiting early must not EPIPE-crash the run
        p.stdin.end(user);
      }),
  );
}

const CHAT_URL = "https://fal.run/openrouter/router/openai/v1/chat/completions";

// LLM chat calls share the account-wide fal slot pool with every generation job (see limit.ts).

type ChatOpts = {
  model?: string;
  system?: string;
  user: string;
  images?: string[]; // public URLs (fal storage)
  maxTokens?: number;
  temperature?: number;
  label?: string;
};

/** Wait out concurrency-cap errors (they don't count as failures), up to ~10 minutes. */
async function withCapRetry<T>(label: string, fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await falSlots.run(fn);
    } catch (e) {
      if (!isConcurrencyError(e) || i >= 200) throw e;
      if (i === 0) note(`${label}: fal concurrency cap hit, waiting for a slot`);
      await sleep(2000 + Math.random() * 2000);
    }
  }
}

class CapError extends Error {}

export async function chat(o: ChatOpts): Promise<string> {
  const model = o.model ?? MODELS.brain;
  if (!cliBroken && !o.images?.length) {
    const t0 = Date.now();
    try {
      const text = await claudeCli(model, o.system, o.user);
      recordCall({ tool: `claude-cli:${cliModel(model)}`, arguments: { label: o.label, system: o.system, user: o.user }, result: { text }, duration_ms: Date.now() - t0 });
      return text;
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      recordCall({ tool: `claude-cli:${cliModel(model)}`, arguments: { label: o.label }, error: msg, duration_ms: Date.now() - t0 });
      if (/authenticate|login|OAuth|ENOENT|not found/i.test(msg)) cliBroken = true; // don't keep trying a signed-out CLI
      note(`claude cli unavailable for ${o.label} (${msg.slice(0, 120)}), using fal`);
    }
  }
  const content: any[] = [{ type: "text", text: o.user }];
  for (const url of o.images ?? []) content.push({ type: "image_url", image_url: { url } });
  let maxTokens = o.maxTokens ?? 6000;

  // Through fal's QUEUE (not the instant endpoint): when the account's slots are busy, queued calls wait
  // their turn instead of being rejected and starved by other queued jobs on the same key.
  const endpoint = o.images?.length ? "openrouter/router/vision" : "openrouter/router";
  for (let attempt = 0; attempt < 3; attempt++) {
    const t0 = Date.now();
    try {
      const d: any = await falRun(
        endpoint,
        {
          model,
          prompt: o.user,
          system_prompt: o.system,
          max_tokens: maxTokens,
          temperature: o.temperature ?? 1,
          reasoning: true, // mandatory on the queued router endpoints
          ...(o.images?.length ? { image_urls: o.images } : {}),
        },
        { timeoutMs: 300_000, retries: 0 },
      );
      const text: string = d?.output ?? "";
      if (!text.trim()) throw new Error(`empty output: ${JSON.stringify(d).slice(0, 300)}`);
      const used = d?.usage?.completion_tokens ?? 0;
      // A reply cut off at the token cap is broken JSON; retry with more room instead of "repairing" it.
      if (used >= maxTokens - 8 && attempt < 2) {
        note(`${o.label}: reply hit max_tokens (${maxTokens}), retrying with ${maxTokens * 2}`);
        maxTokens *= 2;
        continue;
      }
      note(`${o.label ?? "llm"}: ${Math.round((Date.now() - t0) / 1000)}s`);
      return text;
    } catch (e: any) {
      note(`llm ${o.label ?? ""} failed (attempt ${attempt + 1}): ${String(e?.message ?? e).slice(0, 200)}`);
      if (attempt === 2) throw e;
      await sleep(1500);
    }
  }
  throw new Error(`${o.label}: no usable reply`);
}

export function parseJSON<T>(text: string): T {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const raw = fenced ? fenced[1] : text;
  const start = raw.search(/[\[{]/);
  const end = Math.max(raw.lastIndexOf("}"), raw.lastIndexOf("]"));
  return JSON.parse(raw.slice(start, end + 1));
}

const JSON_RULES = `\n\nOUTPUT: one JSON object only, no prose before or after. Escape any double quotes inside strings as \\" (or use single quotes in copy). Keep every string field tight: one or two sentences.`;

export async function chatJSON<T>(o: ChatOpts): Promise<T> {
  const text = await chat({ ...o, user: o.user + JSON_RULES });
  try {
    return parseJSON<T>(text);
  } catch {
    note(`JSON parse failed for ${o.label}, asking for a repair`);
    const fixed = await chat({
      model: MODELS.fast,
      user: `Return ONLY valid JSON (no prose, no code fences) equivalent to this, fixing syntax errors such as unescaped quotes:\n\n${text}`,
      maxTokens: Math.max(4000, Math.ceil(text.length / 2)),
      temperature: 0,
      label: `${o.label}:repair`,
    });
    return parseJSON<T>(fixed);
  }
}

/** Web-grounded LLM call through fal's OpenRouter router (for customer-voice research). */
export async function webResearch(prompt: string, system?: string): Promise<string> {
  // Nice to have, never a blocker: give up after 2 minutes total (including time queued for a slot).
  const capMs = Number(process.env.WEB_RESEARCH_CAP_MS ?? 120_000);
  const job = falRun<any>(
    "openrouter/router",
    { model: MODELS.brain, prompt, system_prompt: system, enable_web_search: true, reasoning: true, max_tokens: 6000, temperature: 0.4 },
    { timeoutMs: 120_000, retries: 0 },
  ).then((d) => d?.output ?? "");
  let done = false;
  job.then(() => (done = true), () => (done = true));
  return Promise.race([job.catch(() => ""), sleep(capMs).then(() => (done ? "" : (note(`web research skipped after ${capMs / 1000}s`), "")))]);
}

/** A model that can actually watch the rendered video. */
export async function watchVideo(videoUrl: string, prompt: string, system?: string): Promise<string> {
  const d = await falRun<any>(
    "openrouter/router/video",
    { model: MODELS.video, prompt, system_prompt: system, video_urls: [videoUrl], reasoning: true, max_tokens: 6000, temperature: 0.3 },
    { timeoutMs: 240_000, retries: 0 },
  );
  return d?.output ?? "";
}

/** A video model watching several videos at once (used for pairwise A/B between cuts). */
export async function watchVideos(videoUrls: string[], prompt: string, system?: string): Promise<string> {
  const d = await falRun<any>(
    "openrouter/router/video",
    { model: MODELS.video, prompt, system_prompt: system, video_urls: videoUrls, reasoning: true, max_tokens: 4000, temperature: 0.2 },
    { timeoutMs: 240_000, retries: 0 },
  );
  return d?.output ?? "";
}

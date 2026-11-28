import { recordCall, note } from "./trace.ts";
import { falRun } from "./fal.ts";
import { falSlots, sleep, isConcurrencyError } from "./limit.ts";
import { MODELS } from "../config.ts";
import "./env.ts";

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
  const content: any[] = [{ type: "text", text: o.user }];
  for (const url of o.images ?? []) content.push({ type: "image_url", image_url: { url } });
  let maxTokens = o.maxTokens ?? 6000;

  for (let attempt = 0; attempt < 3; attempt++) {
    const body = {
      model,
      max_tokens: maxTokens,
      temperature: o.temperature ?? 1,
      messages: [
        ...(o.system ? [{ role: "system", content: o.system }] : []),
        { role: "user", content: o.images?.length ? content : o.user },
      ],
    };
    const t0 = Date.now();
    try {
      const d: any = await withCapRetry(o.label ?? "llm", async () => {
        const r = await fetch(CHAT_URL, {
          method: "POST",
          headers: { Authorization: `Key ${process.env.FAL_KEY}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(240_000),
        });
        const j: any = await r.json();
        if (isConcurrencyError(j)) throw new CapError(JSON.stringify(j));
        return j;
      });
      const choice = d?.choices?.[0];
      const text = choice?.message?.content;
      if (!text) throw new Error(`no content: ${JSON.stringify(d).slice(0, 400)}`);
      // A reply cut off at the token cap is broken JSON; retry with more room instead of "repairing" it.
      if (choice.finish_reason === "length" && attempt < 2) {
        recordCall({ tool: `llm:${model}`, arguments: { label: o.label, max_tokens: maxTokens }, error: "truncated at max_tokens, retrying with 2x", duration_ms: Date.now() - t0 });
        note(`${o.label}: reply hit max_tokens (${maxTokens}), retrying with ${maxTokens * 2}`);
        maxTokens *= 2;
        continue;
      }
      recordCall({
        tool: `llm:${model}`,
        arguments: { label: o.label, system: o.system, user: o.user, images: o.images, max_tokens: maxTokens },
        result: { text, usage: d.usage, finish_reason: choice.finish_reason },
        duration_ms: Date.now() - t0,
      });
      return text;
    } catch (e: any) {
      recordCall({ tool: `llm:${model}`, arguments: { label: o.label, user: o.user }, error: String(e?.message ?? e), duration_ms: Date.now() - t0 });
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

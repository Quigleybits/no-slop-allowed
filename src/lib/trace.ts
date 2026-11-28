import fs from "node:fs";
import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";

export type ToolCall = {
  tool: string;
  arguments: unknown;
  result?: unknown;
  error?: string;
  duration_ms?: number;
};

export type Step = {
  id: string;
  name: string;
  phase: string;
  model: string | null;
  inputs: unknown;
  prompt: string | null;
  tool_calls: ToolCall[];
  outputs: unknown;
  notes?: string[];
  started_at: string;
  duration_ms?: number;
  error?: string;
};

const current = new AsyncLocalStorage<Step>();

/** Shorten long strings (data URIs, giant prompts) so traces stay readable. */
export function clip(v: unknown, max = 4000): unknown {
  if (typeof v === "string") {
    if (v.startsWith("data:")) return `${v.slice(0, 40)}…[${v.length} chars]`;
    return v.length > max ? `${v.slice(0, max)}…[+${v.length - max} chars]` : v;
  }
  if (Array.isArray(v)) return v.map((x) => clip(x, max));
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) o[k] = clip(x, max);
    return o;
  }
  return v;
}

export class Trace {
  data: Record<string, any>;
  file: string;
  private n = 0;

  constructor(file: string, init: Record<string, unknown>) {
    this.file = file;
    this.data = { ...init, started_at: new Date().toISOString(), steps: [] as Step[] };
    this.save();
  }

  set(key: string, value: unknown) {
    this.data[key] = value;
    this.save();
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
  }

  /** Run fn as a named step. Any fal/LLM calls inside are recorded on it automatically. */
  async step<T>(
    name: string,
    meta: { phase: string; model?: string | null; inputs?: unknown; prompt?: string | null },
    fn: (s: Step) => Promise<T>,
  ): Promise<T> {
    const s: Step = {
      id: `step-${++this.n}`,
      name,
      phase: meta.phase,
      model: meta.model ?? null,
      inputs: clip(meta.inputs ?? {}),
      prompt: (clip(meta.prompt ?? null) as string) ?? null,
      tool_calls: [],
      outputs: {},
      started_at: new Date().toISOString(),
    };
    this.data.steps.push(s);
    this.save(); // so the live viewer shows a step the moment it starts
    const t0 = Date.now();
    log(`▶ ${s.id} ${name}`);
    try {
      const out = await current.run(s, () => fn(s));
      if (out !== undefined && (s.outputs as any) && Object.keys(s.outputs as object).length === 0) {
        s.outputs = clip(out);
      }
      return out;
    } catch (e: any) {
      s.error = String(e?.message ?? e);
      throw e;
    } finally {
      s.duration_ms = Date.now() - t0;
      log(`${s.error ? "✗" : "✓"} ${s.id} ${name} (${(s.duration_ms / 1000).toFixed(1)}s)${s.error ? " " + s.error : ""}`);
      this.save();
    }
  }

  finish(extra: Record<string, unknown> = {}) {
    Object.assign(this.data, extra, { finished_at: new Date().toISOString() });
    this.save();
  }
}

export function recordCall(call: ToolCall) {
  const s = current.getStore();
  if (s) s.tool_calls.push(clip(call) as ToolCall);
}

export function note(msg: string) {
  const s = current.getStore();
  if (s) (s.notes ??= []).push(msg);
  log(`  · ${msg}`);
}

export function currentStep(): Step | undefined {
  return current.getStore();
}

// Per-brief log prefix, so parallel briefs in one process stay readable.
const logPrefix = new AsyncLocalStorage<string>();
export function withLogPrefix<T>(p: string, fn: () => Promise<T>): Promise<T> {
  return logPrefix.run(p, fn);
}
export function log(msg: string) {
  const t = new Date().toISOString().slice(11, 19);
  console.log(`${t} ${logPrefix.getStore() ?? ""}${msg}`);
}

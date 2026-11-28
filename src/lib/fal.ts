import fs from "node:fs";
import path from "node:path";
import { fal } from "@fal-ai/client";
import { recordCall, note } from "./trace.ts";
import "./env.ts";
import { falSlots, sleep, isConcurrencyError } from "./limit.ts";

fal.config({ credentials: process.env.FAL_KEY });

/**
 * Submit to fal's queue and poll. The timeout only counts time the job is actually running,
 * so waiting behind the account's concurrency cap never triggers a duplicate (double-billed) retry.
 */
async function queueRun(endpoint: string, input: Record<string, unknown>, runMs: number) {
  const submitted = Date.now();
  const { request_id } = await fal.queue.submit(endpoint, { input });
  let startedAt = 0;
  for (;;) {
    await sleep(startedAt ? 2500 : 1500);
    const st: any = await fal.queue.status(endpoint, { requestId: request_id, logs: false });
    if (st.status === "COMPLETED") break;
    if (st.status === "IN_PROGRESS" && !startedAt) startedAt = Date.now();
    if (st.status === "IN_QUEUE" && Date.now() - submitted > 15 * 60_000) {
      await fal.queue.cancel(endpoint, { requestId: request_id }).catch(() => {});
      throw new Error(`stuck in queue 15 min: ${endpoint}`);
    }
    if (startedAt && Date.now() - startedAt > runMs) throw new Error(`timeout after ${runMs / 1000}s running: ${endpoint} (${request_id})`);
  }
  const res = await fal.queue.result(endpoint, { requestId: request_id });
  const done = Date.now();
  return { data: res.data, request_id, queued_ms: (startedAt || done) - submitted, run_ms: startedAt ? done - startedAt : 0 };
}

export async function falRun<T = any>(
  endpoint: string,
  input: Record<string, unknown>,
  opts: { timeoutMs?: number; retries?: number } = {},
): Promise<T> {
  const { timeoutMs = 300_000, retries = 1 } = opts;
  let lastErr: unknown;
  let capWaits = 0;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const t0 = Date.now();
    try {
      const res = await falSlots.run(() => queueRun(endpoint, input, timeoutMs));
      recordCall({ tool: `fal:${endpoint}`, arguments: input, result: { ...(res.data as object), request_id: res.request_id, queued_ms: res.queued_ms, run_ms: res.run_ms }, duration_ms: Date.now() - t0 });
      return res.data as T;
    } catch (e: any) {
      lastErr = e;
      if (isConcurrencyError(e) && capWaits++ < 60) {
        if (capWaits === 1) note(`fal ${endpoint}: concurrency cap, waiting for a slot`);
        attempt--;
        await sleep(3000 + Math.random() * 1500);
        continue;
      }
      const detail = e?.body ? JSON.stringify(e.body).slice(0, 500) : String(e?.message ?? e);
      recordCall({ tool: `fal:${endpoint}`, arguments: input, error: detail, duration_ms: Date.now() - t0 });
      note(`fal ${endpoint} failed (attempt ${attempt + 1}): ${detail}`);
      // A job that ran past its timeout is still billed; don't pay for a second copy.
      if (/timeout after .* running/.test(String(e?.message))) break;
    }
  }
  throw lastErr;
}

const MIME: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".gif": "image/gif", ".mp4": "video/mp4", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".avif": "image/avif",
};

export async function upload(file: string): Promise<string> {
  const buf = fs.readFileSync(file);
  const type = MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
  const url = await fal.storage.upload(new Blob([buf], { type }));
  recordCall({ tool: "fal:storage.upload", arguments: { file: path.basename(file) }, result: { url } });
  return url;
}

/** Download with retries: a network blip must never throw away a clip we already paid for. */
export async function download(url: string, dest: string): Promise<string> {
  let last: unknown;
  for (let i = 0; i < 5; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (!r.ok) throw new Error(`download ${r.status} ${url}`);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
      return dest;
    } catch (e) {
      last = e;
      note(`download retry ${i + 1}/5 (${String((e as any)?.message ?? e).slice(0, 80)})`);
      await sleep(1000 * (i + 1));
    }
  }
  throw last;
}

/** Pull the first media URL out of any fal response shape. */
export function mediaUrl(data: any): string {
  const u =
    data?.video?.url ?? data?.audio?.url ?? data?.audio_file?.url ?? data?.image?.url ??
    data?.images?.[0]?.url ?? data?.videos?.[0]?.url ?? data?.audio_url ?? data?.url;
  if (!u) throw new Error(`no media url in response: ${JSON.stringify(data).slice(0, 300)}`);
  return u;
}

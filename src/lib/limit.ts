/** Simple semaphore. Shared limits keep us under fal's per-account concurrency caps. */
export class Limit {
  private active = 0;
  private q: (() => void)[] = [];
  private max: number;
  constructor(max: number) {
    this.max = max;
  }
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) await new Promise<void>((r) => this.q.push(r));
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.q.shift()?.();
    }
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** fal returns this when the account's concurrent-request cap is hit; wait and retry rather than fail. */
export function isConcurrencyError(e: unknown): boolean {
  const s = typeof e === "string" ? e : JSON.stringify((e as any)?.body ?? (e as any)?.message ?? e ?? "");
  return /concurrent[_ ]requests[_ ]limit|Reached concurrent requests limit|429/i.test(s);
}

// fal runs this account at 2 concurrent requests across ALL endpoints (queue jobs and LLM calls alike).
// One shared pool of slots keeps every call under that cap. Raise FAL_SLOTS if fal lifts the limit.
export const falSlots = new Limit(Number(process.env.FAL_SLOTS ?? 2));

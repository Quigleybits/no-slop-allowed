// Pairwise A/B judging, ported from Aidey's harness (harness/pipeline.py `pairwise`): ask twice with the order
// swapped; the challenger must win BOTH orders to replace the champion. Far more reliable than absolute scores
// (our video judge rates nearly everything 2-3/10, which can't separate two cuts).
import { chatJSON, watchVideos, parseJSON } from "./llm.ts";
import { MODELS } from "../config.ts";
import { note } from "./trace.ts";

type Vote = { winner: "A" | "B"; reason: string };

export async function pairwise(
  kind: "image" | "video",
  champion: string,
  challenger: string,
  criteria: string,
  label: string,
): Promise<{ winner: string; votes: string[]; reason: string }> {
  const ask = async (a: string, b: string): Promise<Vote> => {
    const prompt = `Compare two candidate ${kind === "image" ? "frames" : "videos"}: A (first) and B (second). ${criteria}
Pick the better one. Return JSON only: {"winner":"A|B","reason":"one line"}`;
    if (kind === "image") return chatJSON<Vote>({ model: MODELS.brain, user: prompt, images: [a, b], temperature: 0.2, maxTokens: 1200, label: `${label}:pair` });
    return parseJSON<Vote>(await watchVideos([a, b], prompt, "You are a strict judge at a creative video competition that rewards novelty and video quality."));
  };
  const orders: [string, string][] = [[champion, challenger], [challenger, champion]];
  const results = await Promise.allSettled(orders.map(([a, b]) => ask(a, b)));
  const votes = results.map((r, i) => (r.status === "fulfilled" ? (String(r.value.winner).toUpperCase().startsWith("A") ? orders[i][0] : orders[i][1]) : champion));
  const winner = votes.every((v) => v === challenger) ? challenger : champion;
  const reason = results.map((r) => (r.status === "fulfilled" ? r.value.reason : "vote failed")).join(" | ");
  note(`${label}: pairwise ${winner === challenger ? "challenger won both orders" : "champion kept"} (${reason.slice(0, 160)})`);
  return { winner, votes, reason };
}

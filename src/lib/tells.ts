// Deterministic "AI tells" gate (adapted from NoteSurge writing-evals.ts). Free, instant, runs before the LLM judge.
const AI_TELLS = [
  "delve", "in today's fast-paced", "game-changer", "game changer", "unlock the power", "it's important to note", "in conclusion",
  "tapestry", "embark on", "testament to", "elevate your", "elevate", "unleash", "revolutionary", "revolutionize", "seamless",
  "next level", "next-level", "obsessed", "must-have", "level up", "supercharge", "say goodbye to", "look no further", "whether you're",
  "not just", "more than just", "it's not about", "imagine a world", "the ultimate", "cutting-edge", "transform your",
];
const PREAMBLE = /^(here is|here's|sure[,!]|certainly|absolutely[,!]|as an ai)/i;

export function lintLines(lines: { where: string; text: string }[]): string[] {
  const out: string[] = [];
  for (const { where, text } of lines) {
    if (!text?.trim()) continue;
    const low = text.toLowerCase();
    for (const t of AI_TELLS) if (low.includes(t)) out.push(`${where}: uses AI/ad cliché "${t}"`);
    if (/—/.test(text)) out.push(`${where}: em dash (reads as AI-written)`);
    if (PREAMBLE.test(text.trim())) out.push(`${where}: assistant-style preamble`);
    if (/#\w/.test(text)) out.push(`${where}: hashtag`);
    if ((text.match(/,/g) ?? []).length >= 2 && /, and /.test(text) && text.split(/\s+/).length < 25) out.push(`${where}: rule-of-three list (AI rhythm)`);
  }
  return out;
}

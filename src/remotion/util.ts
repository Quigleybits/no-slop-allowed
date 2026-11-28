import type { RenderProps, RenderWord } from "../phases/render-remotion.ts";

export type Brand = RenderProps["brand"];

export const HEAVY_STACK = '"Arial Black", "Helvetica Neue", Helvetica, Arial, sans-serif';
export const SERIF_STACK = 'Georgia, "Times New Roman", serif';
export const SANS_STACK = '"Helvetica Neue", Helvetica, Arial, sans-serif';
export const BRAND_FONT_NAME = "AdBrandFont";

/** Font family for display text (type cards, end card, tiktok captions, labels). */
export function displayFont(brand: Brand): string {
  if (brand.fontFile) return `"${BRAND_FONT_NAME}", ${HEAVY_STACK}`;
  if (brand.fontFamily) return `"${brand.fontFamily}", ${HEAVY_STACK}`;
  return HEAVY_STACK;
}

/** 0..1 pulse that spikes on each beat and decays over ~0.3s. */
export function beatPulse(t: number, beats: number[]): number {
  let best = Infinity;
  for (const b of beats) {
    const d = t - b;
    if (d >= 0 && d < best) best = d;
  }
  if (best > 0.35) return 0;
  return Math.exp(-best * 12);
}

function hexToRgb(hex: string): [number, number, number] | null {
  let h = hex.trim().replace(/^#/, "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  if (!/^[0-9a-fA-F]{6}/.test(h)) return null;
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/** Black or white, whichever reads better on the given colour. */
export function readableOn(hex: string): string {
  const rgb = hexToRgb(hex);
  if (!rgb) return "#ffffff";
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.4 ? "#0a0a0a" : "#ffffff";
}

export function withAlpha(hex: string, a: number): string {
  const rgb = hexToRgb(hex);
  if (!rgb) return hex;
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;
}

export type CaptionGroup = { words: RenderWord[]; start: number; end: number };

/** Groups absolute-timed words into short caption chunks. */
export function groupWords(words: RenderWord[], maxWords: number, maxGap = 0.45): CaptionGroup[] {
  const sorted = words.filter((w) => w.text && w.text.trim()).slice().sort((a, b) => a.start - b.start);
  const groups: CaptionGroup[] = [];
  let cur: RenderWord[] = [];
  const flush = () => {
    if (cur.length) groups.push({ words: cur, start: cur[0].start, end: cur[cur.length - 1].end });
    cur = [];
  };
  for (let i = 0; i < sorted.length; i++) {
    const w = sorted[i];
    const prev = cur[cur.length - 1];
    const dangling = prev && /^(a|an|the|to|of|on|in|at|for|with|and|or|but|my|your|it|is|i|you|we|this|that|so|just|no|not)$/i.test(prev.text.replace(/[^a-z']/gi, ""));
    // Let a group run one word long rather than strand a sentence's last word ("THEM.") or end on "the"/"to".
    const closes = /[.!?]$/.test(w.text.trim());
    if (prev && (w.start - prev.end > maxGap || (cur.length >= maxWords && !((dangling || closes) && cur.length < maxWords + 1)))) flush();
    cur.push(w);
    const endsSentence = /[.!?,;:]$/.test(w.text.trim());
    const charCount = cur.reduce((n, x) => n + x.text.length + 1, 0);
    if ((endsSentence && cur.length >= 2) || charCount > maxWords * 6) flush();
  }
  flush();
  // Hold each group on screen until the next one starts (max 0.6s past its last word).
  for (let i = 0; i < groups.length; i++) {
    const next = groups[i + 1];
    const hold = groups[i].end + 0.6;
    groups[i].end = next ? Math.min(next.start, hold) : hold;
  }
  return groups;
}

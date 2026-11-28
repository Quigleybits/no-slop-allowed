// Taste cards, ported from Aidey's Python harness (harness/taste.py). A card is a point of view:
// principles plus a "never" list over a shared craft layer. The SAME card goes to every writer and every
// judge, so the taste steers both what is made and what wins. (Adapted: talking heads are allowed here.)
export const CRAFT = [
  "One clear focal point per frame.",
  "Composition with a readable hierarchy: the eye knows where to go first.",
  "One palette, one lens language and one lighting plan across every shot.",
  "No artefacts: no warped hands or faces, melted objects, garbled text or broken physics.",
  "Motion is motivated and smooth: every camera move has a reason.",
];

export const TASTES: Record<string, { for: string; principles: string[]; never: string[] }> = {
  "stop-the-scroll": {
    for: "content whose job is to grab attention in a feed",
    principles: [
      "One bold idea that reads in under a second.",
      "A hook in the first two seconds: an image or line the viewer has not seen before.",
      "Strong contrast in colour, scale or speed between shots.",
      "Escalate: every shot raises the stakes of the one before.",
      "End on a payoff that reframes the opening.",
    ],
    never: ["slow fade-in openings", "generic b-roll", "muted beige palettes", "product turntables", "talking heads with nothing to say"],
  },
  "earn-trust": {
    for: "content whose job is to make a product feel credible and well made",
    principles: [
      "Restraint: fewer, longer, calmer shots.",
      "Honest material detail: real textures, real wear, real light.",
      "Show the product doing its job, do not claim it.",
      "Natural light and a still or slow camera.",
      "Quiet confidence in the sound: room tone and real sounds over hype music.",
    ],
    never: ["gimmicks", "glitch or neon effects", "fake smiles", "hype slogans", "lens flares for their own sake"],
  },
  delight: {
    for: "content whose job is to make people smile and remember the brand",
    principles: [
      "Warmth and wit: a small joke that pays off by the end.",
      "Tactile, handmade texture: things you want to touch.",
      "A character or object with a personality.",
      "A surprise in the turn shot.",
      "Colour that feels joyful, not corporate.",
    ],
    never: ["cynicism", "cold corporate gloss", "stock lifestyle shots", "cheesy puns", "crowds of smiling people"],
  },
};

export function renderTaste(name?: string): string {
  const card = TASTES[name ?? ""] ?? TASTES["stop-the-scroll"];
  const n = TASTES[name ?? ""] ? name : "stop-the-scroll";
  return [
    `TASTE CARD: ${n} (${card.for})`,
    "Craft (always):",
    ...CRAFT.map((c) => `- ${c}`),
    "Point of view:",
    ...card.principles.map((p) => `- ${p}`),
    `Never: ${card.never.join("; ")}.`,
  ].join("\n");
}

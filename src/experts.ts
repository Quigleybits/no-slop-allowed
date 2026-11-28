// Expert cards, ported from Aidey's Python harness (harness/experts.py). An expert is a MEDIUM plus a
// SHOT GRAMMAR: how the film is made, not what it believes. Concepts name one; the plan follows its medium
// for every generated (non-talking) shot. Gives us range beyond photoreal: stop-motion, surreal, graphic sets.
// If a card conflicts with the taste card, the taste card's never list wins.
export const EXPERTS: Record<string, { for: string; medium: string; grammar: string; never: string[] }> = {
  "ugc-selfie": {
    for: "A creator-led video: a real person on their phone camera telling or reacting.",
    medium: "Real smartphone footage: front camera at arm's length, available light, lived-in rooms, slight handheld sway, cutaways filmed on the same phone.",
    grammar: "Hook: the line or face to camera. Turn: cut to the what (their life, the problem). Payoff: the proof moment on screen, back to their face.",
    never: ["studio lighting", "posed smiles", "cinematic slow motion on the creator"],
  },
  "product-cinema": {
    for: "A physical product where material, build or taste is the story.",
    medium: "Photoreal live action. Macro lens work, real materials, one motivated light source, shallow depth of field.",
    grammar: "Hook: a macro detail that hides what the product is. Turn: the product at work in a real hand or place. Payoff: one hero frame.",
    never: ["turntables", "a product that floats in a void", "white studio sweeps"],
  },
  "handmade-animation": {
    for: "Software, a service or an abstract benefit. Brands with a playful voice.",
    medium: "Stop-motion look. Clay, felt, paper or card on a miniature set. Visible fingerprints and seams. Motion that steps slightly.",
    grammar: "Hook: a small character or object with a problem. Turn: a transformation made from the material itself. Payoff: a last small joke.",
    never: ["a glossy 3D render look", "photoreal humans", "more than two characters in a shot"],
  },
  "human-documentary": {
    for: "A product that changes one moment in the day of a person. Briefs about trust or community.",
    medium: "Observational live action. Handheld camera, available light, one person, hands and faces, real rooms with wear.",
    grammar: "Hook: the moment before. Turn: the moment of use, held in one take. Payoff: the quiet moment after.",
    never: ["posed smiles", "groups", "slow-motion hero shots"],
  },
  "surreal-metaphor": {
    for: "A brief with one benefit that one impossible image can show.",
    medium: "A photoreal picture of an unreal event. One rule of the world breaks (scale, gravity or material) and all else stays ordinary.",
    grammar: "Hook: the ordinary world. Turn: the rule breaks. Payoff: the world after the break, with the product as the cause.",
    never: ["more than one broken rule", "dream haze", "strangeness with no link to a product truth"],
  },
  "graphic-set": {
    for: "Design, fashion, sport and music brands. Products with a strong shape or colour.",
    medium: "Built sets in flat blocks of 2 or 3 colours. Symmetrical frames, hard light, locked camera, objects or bodies that move in a pattern.",
    grammar: "Hook: a pattern. Turn: one element breaks the pattern. Payoff: the pattern resolves around the product.",
    never: ["gradients", "handheld camera", "busy backgrounds", "typography in a shot (the end card carries the words)"],
  },
};

export function expertMenu(): string {
  return Object.entries(EXPERTS).map(([k, e]) => `- ${k}: ${e.for}`).join("\n");
}

export function renderExpert(name?: string): string {
  const e = EXPERTS[name ?? ""];
  if (!e) return "";
  return [
    `EXPERT CARD: ${name} (${e.for})`,
    `Medium: ${e.medium}`,
    `Shot grammar: ${e.grammar}`,
    `Never: ${e.never.join("; ")}.`,
    "If this card conflicts with the taste card, the taste card's never list wins.",
  ].join("\n");
}

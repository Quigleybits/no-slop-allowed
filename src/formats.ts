// The format menu. Each run samples several, writes one concept per format, and the judge picks.
// `shots` lists the shot types the format may use (see phases/plan.ts for what each type renders as).
export type Format = {
  id: string;
  name: string;
  pitch: string;
  craft: string; // what makes this format good rather than generic
  shots: ("talking" | "reaction" | "broll" | "product" | "type")[];
  captions: "tiktok" | "doc" | "minimal" | "none";
};

export const FORMATS: Format[] = [
  {
    id: "storytime",
    name: "Talking-head storytime",
    pitch: "A creator tells their own 0 to 1 to camera, like a friend: where they were, the moment it changed, and how the product made the jump. The highest-value UGC format.",
    craft: "Open mid-story on the most surprising line ('half my class got caught using chatgpt', 'i furnished my whole flat for $200'). Specific numbers, names and places. Cut away to the proof moment on screen as they describe it, then back to their face for the payoff. Sounds told, not scripted.",
    shots: ["talking", "product", "broll", "type"],
    captions: "tiktok",
  },
  {
    id: "silent_ugc",
    name: "Silent UGC reaction",
    pitch: "A real-looking person reacts to camera in silence (shock, disbelief, relief, 'wait, what') while a lowercase text hook sits on screen from frame 1; cut to the product by second 3. 8-12s total. No voiceover, no talking.",
    craft: "The text does the selling, the face makes people believe the text. Hook in the buyer's own words, TikTok-native lowercase with ?? or POV: (e.g. 'someone made strava but for the gym??', '3 years at the gym and NOW i find this???'). The reaction must match the hook's emotion. Slightly awkward and unpolished beats slick. Product beat is short and visual; or skip the product and put the name in the hook.",
    shots: ["reaction", "product", "broll"],
    captions: "none",
  },
  {
    id: "ugc_creator",
    name: "UGC creator testimonial",
    pitch: "A specific, believable creator talks to their phone camera about the product, cut with b-roll of it in their life.",
    craft: "Cast from a real audience segment, not a generic influencer. Imperfect phone framing, a real setting with mess, a hook line in the first 1.5s, natural speech with a false start or aside. Never says 'game changer' or 'obsessed'.",
    shots: ["talking", "broll", "product"],
    captions: "tiktok",
  },
  {
    id: "reply_to_comment",
    name: "Replying to a real comment",
    pitch: "TikTok 'replying to @user' style: a creator answers a real question or doubt pulled from the research.",
    craft: "The comment must be a genuine objection or question from the customer voice research. The answer shows, not tells: cut to the product proving the point.",
    shots: ["talking", "broll", "product", "type"],
    captions: "tiktok",
  },
  {
    id: "product_narrates",
    name: "The product narrates",
    pitch: "The product speaks in first person with a sharp, specific personality, over macro and point-of-view shots of its life.",
    craft: "The voice must come from real product truths (specs, rituals, what owners do to it). Dry wit beats wackiness. Point-of-view shots from the product's position.",
    shots: ["broll", "product", "type"],
    captions: "minimal",
  },
  {
    id: "honest_ad",
    name: "The honest ad",
    pitch: "An ad that openly owns the real complaints from reviews, then shows why people buy it anyway.",
    craft: "Name the real objections verbatim. The turn must be earned by a specific truth, not a slogan. Self-aware, warm, never sarcastic about the customer.",
    shots: ["talking", "broll", "product", "type"],
    captions: "tiktok",
  },
  {
    id: "mockumentary",
    name: "Nature-documentary mockumentary",
    pitch: "A hushed documentary narrator observes the customer (or the product) in its natural habitat.",
    craft: "An original narrator voice, never an imitation of a real presenter. Deadpan observation of very specific behaviour from the research. Wide, patient, beautifully lit shots that contrast with the absurd narration.",
    shots: ["broll", "product", "type"],
    captions: "doc",
  },
  {
    id: "beat_piece",
    name: "Audio-first beat piece",
    pitch: "The soundtrack comes first; every cut and motion lands on the beat. Minimal words, maximum rhythm.",
    craft: "Music is built from or about the product's world. Short shots (0.5 to 2s), graphic compositions, a single typographic line at the end. Feels edited by a human.",
    shots: ["broll", "product", "type"],
    captions: "none",
  },
  {
    id: "street_interview",
    name: "Street interview / vox pop",
    pitch: "A handheld interviewer stops 2-3 very different people on the street with one sharp question about the category.",
    craft: "The question must be surprising. Each person is a different audience segment. Answers are short, funny, real-sounding. Ends on the product as the answer.",
    shots: ["talking", "broll", "product"],
    captions: "tiktok",
  },
  {
    id: "kinetic_type",
    name: "Kinetic typography manifesto",
    pitch: "Bold, brand-coloured motion type carries a short manifesto, punctuated by hero shots of the real product.",
    craft: "The words are the idea: specific, rhythmic, quotable, drawn from real truths. Type shots are rendered in code (pixel-sharp), product shots are cinematic.",
    shots: ["type", "product", "broll"],
    captions: "none",
  },
];

export function pickFormats(n: number, avoid: string[], rnd: () => number): Format[] {
  // Prefer formats this brief hasn't used recently, then shuffle.
  const fresh = FORMATS.filter((f) => !avoid.includes(f.id));
  const pool = (fresh.length >= n ? fresh : FORMATS).slice();
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, n);
}

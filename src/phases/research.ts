import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { Trace, note } from "../lib/trace.ts";
import { upload } from "../lib/fal.ts";
import { captureSite } from "../lib/browser.ts";
import { chatJSON, webResearch } from "../lib/llm.ts";
import { MODELS } from "../config.ts";

export type Brief = { title: string; url: string | null; description: string; raw: string; slug: string };

export type ProductImage = { url: string; local: string; kind: string; description: string };

export type Research = {
  brand: string;
  product: string;
  one_liner: string;
  category: string;
  truths: string[]; // specific, checkable facts about the product
  audience_segments: { name: string; who: string; desire: string; setting: string }[];
  customer_voice: string[]; // real phrases people use
  objections: string[]; // honest complaints and doubts
  category_cliches: string[]; // what every ad in this category does, to avoid
  tone_words: string[];
  palette: string[]; // hex colours
  visual_identity: string;
  product_appearance: string; // precise physical description for image prompts
  trending_sounds?: string[];
  taste?: string; // taste card (ported from Aidey's harness): stop-the-scroll | earn-trust | delight
  stories?: { why: string; what: string; proof_moment: string; hook_seed: string; evidence: string; rank_reason: string }[];
  validated_hooks?: string[]; // what's trending on TikTok/Reels for this category (music is generated in that style)
  images: ProductImage[];
  logo: ProductImage | null;
  brand_font_file?: string; // local copy of the site's heading web font (woff2/woff/ttf/otf)
  brand_font_family?: string;
  site_screenshots?: string[]; // local PNGs: mobile 1080x1920 + desktop 1440x900
};

export function parseBrief(file: string): Brief {
  const raw = fs.readFileSync(file, "utf8");
  const title = raw.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? path.basename(file, ".md");
  const url = raw.match(/URL:\s*(\S+)/i)?.[1] ?? raw.match(/https?:\/\/\S+/)?.[0] ?? null;
  const description = raw
    .replace(/^#.*$/m, "")
    .replace(/URL:.*$/im, "")
    .trim();
  const slug = path.basename(file, path.extname(file));
  return { title, url, description, raw, slug };
}

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

function abs(u: string, base: string) {
  try {
    return new URL(u.replace(/&amp;/g, "&"), base).toString();
  } catch {
    return null;
  }
}

type Scrape = {
  title: string; meta: Record<string, string>; text: string; images: string[]; logos: string[]; colors: string[];
  fonts?: { family: string; url: string; weight?: string }[]; fontFile?: string; fontFamily?: string; screenshots?: string[]; source?: string; errors?: string[];
};

/** Headless Chrome first (JS-heavy sites), plain fetch in parallel as a fallback; image lists merged. */
async function scrape(url: string, outDir: string): Promise<Scrape> {
  const [b, f] = await Promise.allSettled([captureSite(url, outDir), fetchScrape(url)]);
  const br = b.status === "fulfilled" ? b.value : null;
  const fe = f.status === "fulfilled" ? f.value : null;
  const browserOk = !!br && (br.text.length > 200 || br.images.length > 0);
  if (!browserOk && !fe) throw new Error(`browser: ${b.status === "rejected" ? b.reason?.message : br?.errors?.join("; ")}; fetch: ${f.status === "rejected" ? f.reason?.message : "empty"}`);
  if (!browserOk) return { ...fe!, fonts: br?.fonts, fontFile: br?.fontFile, fontFamily: br?.fontFamily, screenshots: br?.screenshots, source: "fetch", errors: br?.errors };
  const uniq = (xs: (string | undefined)[]) => [...new Set(xs.filter(Boolean) as string[])];
  return {
    title: br!.title || fe?.title || "",
    meta: { ...(fe?.meta ?? {}), ...br!.meta },
    text: br!.text.length >= (fe?.text.length ?? 0) * 0.5 ? br!.text : fe!.text,
    images: uniq([...br!.images, ...(fe?.images ?? [])]).slice(0, 40),
    logos: uniq([...br!.logos, ...(fe?.logos ?? [])]).slice(0, 6),
    colors: uniq([...br!.colors, ...(fe?.colors ?? [])]).slice(0, 12),
    fonts: br!.fonts,
    fontFile: br!.fontFile,
    fontFamily: br!.fontFamily,
    screenshots: br!.screenshots,
    source: fe ? "browser+fetch" : "browser",
    errors: br!.errors,
  };
}

async function fetchScrape(url: string): Promise<Scrape> {
  const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "text/html" }, redirect: "follow", signal: AbortSignal.timeout(20_000) });
  const html = await r.text();
  const meta: Record<string, string> = {};
  for (const m of html.matchAll(/<meta\s+[^>]*?(?:property|name)=["']([^"']+)["'][^>]*?content=["']([^"']*)["'][^>]*>/gi)) meta[m[1].toLowerCase()] = m[2];
  for (const m of html.matchAll(/<meta\s+[^>]*?content=["']([^"']*)["'][^>]*?(?:property|name)=["']([^"']+)["'][^>]*>/gi)) meta[m[2].toLowerCase()] ??= m[1];
  const title = html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim() ?? "";
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&rsquo;/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 8000);

  const imgs = new Set<string>();
  const logos = new Set<string>();
  for (const k of ["og:image", "og:image:url", "twitter:image", "twitter:image:src"]) if (meta[k]) imgs.add(abs(meta[k], url)!);
  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    const src =
      tag.match(/\bsrcset=["']([^"']+)["']/i)?.[1]?.split(",").map((s) => s.trim().split(/\s+/)[0]).pop() ??
      tag.match(/\b(?:data-src|src)=["']([^"']+)["']/i)?.[1];
    if (!src || src.startsWith("data:")) continue;
    const a = abs(src, url);
    if (!a) continue;
    if (/logo/i.test(tag)) logos.add(a);
    else if (!/\.svg(\?|$)|sprite|icon|pixel|tracking|1x1|badge|flag/i.test(a)) imgs.add(a);
  }
  for (const m of html.matchAll(/<link\b[^>]*rel=["'][^"']*(apple-touch-icon|icon)[^"']*["'][^>]*>/gi)) {
    const href = m[0].match(/href=["']([^"']+)["']/i)?.[1];
    if (href) logos.add(abs(href, url)!);
  }
  const colors = [...new Set([meta["theme-color"], ...[...html.matchAll(/#[0-9a-fA-F]{6}\b/g)].map((m) => m[0].toLowerCase())].filter(Boolean))].slice(0, 12) as string[];
  return { title, meta, text, images: [...imgs].filter(Boolean).slice(0, 16), logos: [...logos].filter(Boolean).slice(0, 4), colors };
}

/**
 * Download candidate images (in prominence order), flatten transparency onto white, convert to JPEG the
 * models accept, drop tiny ones and near-duplicates, then rank: >=500px short side first, product-on-plain-
 * background shots next, page prominence after that. Up to 12 images, plus up to 2 logos at the end.
 */
async function grabImages(urls: string[], dir: string, logoUrls: string[] = []): Promise<{ src: string; local: string; w: number; h: number }[]> {
  fs.mkdirSync(dir, { recursive: true });
  type Cand = { src: string; local: string; w: number; h: number; order: number; plain: boolean; thumb: Buffer; logo: boolean };
  const one = async (src: string, i: number, logo: boolean): Promise<Cand | null> => {
    try {
      const r = await fetch(src, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(15_000) });
      if (!r.ok) return null;
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length < (logo ? 1500 : 8000)) return null;
      const rawFile = path.join(dir, `raw-${logo ? "l" : ""}${i}`);
      fs.writeFileSync(rawFile, buf);
      const jpg = path.join(dir, `${logo ? "logo" : "img"}-${i}.jpg`);
      try {
        execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", rawFile, "-filter_complex",
          "[0:v]scale='min(1600,iw)':-2,format=rgba[fg];color=c=white:s=16x16[c];[c][fg]scale2ref[bg][fg2];[bg][fg2]overlay=format=auto:shortest=1,format=yuvj420p",
          "-frames:v", "1", "-q:v", "3", jpg]);
      } finally {
        fs.rmSync(rawFile, { force: true });
      }
      const [w, h] = execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", jpg]).toString().trim().split(",").map(Number);
      if (Math.min(w, h) < (logo ? 100 : 300)) return void fs.rmSync(jpg, { force: true }), null;
      // 16x16 thumbnail: border uniformity = plain background; also reused for duplicate detection.
      const px = execFileSync("ffmpeg", ["-v", "error", "-i", jpg, "-vf", "scale=16:16", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
      const at = (x: number, y: number) => [px[(y * 16 + x) * 3], px[(y * 16 + x) * 3 + 1], px[(y * 16 + x) * 3 + 2]];
      const border: number[][] = [];
      for (let k = 0; k < 16; k++) border.push(at(k, 0), at(k, 15), at(0, k), at(15, k));
      const mean = [0, 1, 2].map((c) => border.reduce((a, p) => a + p[c], 0) / border.length);
      const dev = Math.max(...[0, 1, 2].map((c) => Math.sqrt(border.reduce((a, p) => a + (p[c] - mean[c]) ** 2, 0) / border.length)));
      // Blank/near-solid images (placeholders, empty lazy slots) carry nothing.
      const lum = Array.from({ length: 256 }, (_, k) => px[k * 3] + px[k * 3 + 1] + px[k * 3 + 2]);
      const lm = lum.reduce((a, v) => a + v, 0) / 256;
      if (!logo && Math.sqrt(lum.reduce((a, v) => a + (v - lm) ** 2, 0) / 256) < 10) return void fs.rmSync(jpg, { force: true }), null;
      return { src, local: jpg, w, h, order: i, plain: dev < 14, thumb: px, logo };
    } catch {
      return null; /* skip images ffmpeg can't read (svg, avif on old builds, etc.) */
    }
  };
  const imgUrls = [...new Set(urls)].slice(0, 30);
  const logoList = [...new Set(logoUrls)].filter((u) => !imgUrls.includes(u)).slice(0, 4);
  const all = (await Promise.all([...imgUrls.map((u, i) => one(u, i, false)), ...logoList.map((u, i) => one(u, i, true))])).filter(Boolean) as Cand[];
  // Same picture at another size/URL: same aspect and a near-identical 16x16 colour thumbnail.
  const diff = (a: Buffer, b: Buffer) => { let d = 0; for (let k = 0; k < 768; k++) d += Math.abs(a[k] - b[k]); return d / 768; };
  const kept: Cand[] = [];
  for (const c of all.filter((c) => !c.logo).sort((a, b) => a.order - b.order)) {
    const dup = kept.findIndex((k) => diff(k.thumb, c.thumb) < 6 && Math.abs(k.w / k.h - c.w / c.h) < 0.05);
    if (dup < 0) kept.push(c);
    else if (Math.min(c.w, c.h) > Math.min(kept[dup].w, kept[dup].h)) kept[dup] = { ...c, order: kept[dup].order };
  }
  const score = (c: Cand) => (Math.min(c.w, c.h) >= 500 ? 2 : 0) + (c.plain ? 1 : 0) - c.order * 0.03;
  const best = kept.sort((a, b) => score(b) - score(a)).slice(0, 12);
  const logos = all.filter((c) => c.logo).sort((a, b) => a.order - b.order).slice(0, 2);
  const keep = new Set([...best, ...logos].map((c) => c.local));
  for (const c of all) if (!keep.has(c.local)) fs.rmSync(c.local, { force: true });
  return [...best, ...logos].map(({ src, local, w, h }) => ({ src, local, w, h }));
}

export async function research(brief: Brief, trace: Trace, workDir: string): Promise<Research> {
  const site = await trace.step("scrape-site", { phase: "research", inputs: { url: brief.url } }, async (s) => {
    if (!brief.url) return null;
    try {
      const sc = await scrape(brief.url, path.join(workDir, "research", "site"));
      s.tool_calls.push({ tool: sc.source === "fetch" ? "http:fetch" : "chrome:capture", arguments: { url: brief.url }, result: { source: sc.source, title: sc.title, images: sc.images.length, logos: sc.logos, text_chars: sc.text.length, errors: sc.errors } });
      s.outputs = {
        title: sc.title, meta_description: sc.meta["description"] ?? sc.meta["og:description"], images: sc.images, logos: sc.logos, colors: sc.colors,
        fonts: sc.fonts, font_family: sc.fontFamily, font_file: sc.fontFile, screenshots: sc.screenshots,
      };
      return sc;
    } catch (e: any) {
      note(`scrape failed: ${e.message}; continuing from the brief alone`);
      return null;
    }
  });

  // Customer voice from the open web runs in parallel with image handling.
  const voiceP = trace.step("customer-voice-search", { phase: "research", model: MODELS.brain }, async (s) => {
    const prompt = `Research what REAL people say about "${brief.title}" (${brief.url ?? ""}). ${brief.description}

Search reviews, Reddit threads, forum posts, YouTube/TikTok comments and press. Report, with no marketing gloss:
1. 10-15 verbatim or near-verbatim phrases real customers use (love AND complaints), with where they came from.
2. The specific moments/situations people use it in.
3. Honest objections, doubts and running jokes.
4. Who actually buys it (be specific: jobs, scenes, subcultures).
5. Concrete product facts: specs, prices, features, numbers.
6. Recent news or cultural moments around it (2025-2026).
8. HOOK HUNT: for the reasons people want this kind of product, find the top-performing short-form videos (TikTok, Reels, YouTube Shorts) around that desire, not around the product category: storytimes, "how I…", "POV", apartment tours, confessions. List 6-10 hooks verbatim (the first line said or shown), with view counts if you can see them and the container (talking head storytime, tour, series, skit, screen recording).
7. SOUND: what audio is trending on TikTok and Instagram Reels right now under content in this category or for this audience? Describe 3 trending sound styles concretely (genre, tempo, instrumentation, texture, and the trend/meme format each belongs to, e.g. "sped-up nostalgic R&B used for 'POV you finally found…' reveals"). Name example tracks if you know them.
Be concrete. Quote people. No generic adjectives.`;
    s.prompt = prompt;
    try {
      return await webResearch(prompt, "You are a sharp consumer-insight researcher. You report what people actually say, not what brands say.");
    } catch (e: any) {
      note(`web research failed: ${e.message}`);
      return "";
    }
  });

  let siteShots: { local: string; url: string }[] = [];
  const imgs = await trace.step("collect-product-images", { phase: "research" }, async (s) => {
    const cands = await grabImages(site?.images ?? [], path.join(workDir, "research"), site?.logos ?? []);
    const uploaded = await Promise.all(cands.map(async (c) => ({ ...c, url: await upload(c.local) })));
    siteShots = (await Promise.all((site?.screenshots ?? []).map(async (local) => ({ local, url: await upload(local).catch(() => "") })))).filter((x) => x.url);
    s.outputs = { downloaded: cands.length, uploaded: uploaded.map((u) => ({ src: u.src, url: u.url, w: u.w, h: u.h })), screenshots: siteShots };
    return uploaded;
  });

  const voice = await voiceP;

  return trace.step("synthesise-brand-sheet", { phase: "research", model: MODELS.brain }, async (s) => {
    const prompt = `BRIEF:
${brief.raw}

WEBSITE (${site?.title ?? "unavailable"}):
meta: ${JSON.stringify(site?.meta ?? {}).slice(0, 1500)}
colours found in css: ${site?.colors?.join(", ") ?? "none"}
web fonts in use: ${site?.fontFamily ? `${site.fontFamily} (headings)` : "unknown"}${site?.fonts?.length ? `; all: ${[...new Set(site.fonts.map((f) => f.family))].join(", ")}` : ""}
page text: ${site?.text?.slice(0, 6000) ?? "unavailable"}

CUSTOMER VOICE RESEARCH:
${voice || "unavailable"}

ATTACHED: ${imgs.length} images scraped from the site, in order (index 0..${imgs.length - 1}).${siteShots.length ? `
The LAST ${siteShots.length} attached images (index ${imgs.length}..${imgs.length + siteShots.length - 1}) are screenshots of the brand's website (mobile, then desktop). Classify them as "junk" for product purposes, but use them to describe visual_identity (layout, type, colour, photography style).` : ""}

Build the brand sheet a top creative director would want before writing a single idea.
STORIES: list 3-5 stories, ranked best first. A story is why → what → how: the why is the hook (a 0 to 1 transformation the buyer wants), the what is the body (the filmable user action), the how is the payoff (the proof moment, always visual). Rank by what the feed has already proved (big videos around that why, especially where nobody ties it to a product like this one) and by whether the product can visibly deliver the proof moment. Be ruthlessly specific; anything that could describe any brand in the category is worthless.
For each attached image, classify it: "product" (clean shot of the actual product), "lifestyle" (product in use), "logo", or "junk" (unrelated, UI chrome, people-only stock, banners with lots of text).

Return JSON:
{
 "brand": "", "product": "the specific thing being promoted", "one_liner": "", "category": "",
 "truths": ["8-12 specific facts, numbers, features, rituals"],
 "audience_segments": [{"name":"", "who":"very specific person", "desire":"what they really want", "setting":"where they'd watch/use"}],
 "customer_voice": ["8-12 real phrases from the research"],
 "objections": ["honest doubts/complaints"],
 "category_cliches": ["6-10 things every ad in this category does that we must avoid"],
 "tone_words": ["5 words"], "palette": ["#hex brand colours, 2-5"],
 "visual_identity": "how the brand looks: type, colour, photography style",
 "taste": "stop-the-scroll|earn-trust|delight: the point of view that fits this brief's job",
 "taste_reason": "one line",
 "stories": [{"why":"the psychographic reason, as a 0 to 1: from <current situation> to <the situation they want>", "what":"the specific, filmable thing the user is doing in their life when they need this (not 'using the app')", "proof_moment":"the first visual moment where the product makes the 0 to 1 happen (a screen, an action, a result we can show with the real product images)", "hook_seed":"the sentence this buyer already says to themselves", "evidence":"which researched videos/posts/quotes show the feed already cares", "rank_reason":"why this ranks where it does"}],
 "validated_hooks": ["verbatim hooks from the hook hunt with views + container, e.g. '\"I furnished my entire apartment for $200\" (2.1M, apartment tour)'"],
 "trending_sounds": ["3 trending TikTok/Reels sound styles for this category from the research: genre, tempo, instrumentation, texture, the trend it is used for, example track if known"],
 "product_appearance": "precise physical description of the product so an image model can draw it faithfully (shape, colours, materials, markings, scale)",
 "images": [{"index":0, "kind":"product|lifestyle|logo|junk", "description":"what it shows"}]
}`;
    s.prompt = prompt;
    const sheet = await chatJSON<any>({ model: MODELS.brain, user: prompt, images: [...imgs.map((i) => i.url), ...siteShots.map((x) => x.url)], maxTokens: 10000, temperature: 0.4, label: "brand-sheet" });
    const classified: ProductImage[] = (sheet.images ?? [])
      .filter((x: any) => imgs[x.index] && x.kind !== "junk")
      .map((x: any) => ({ url: imgs[x.index].url, local: imgs[x.index].local, kind: x.kind, description: x.description }));
    const res: Research = {
      ...sheet,
      images: classified.filter((i) => i.kind !== "logo"),
      logo: classified.find((i) => i.kind === "logo") ?? null,
      brand_font_file: site?.fontFile,
      brand_font_family: site?.fontFamily,
      site_screenshots: site?.screenshots?.length ? site.screenshots : undefined,
    };
    s.outputs = res;
    fs.writeFileSync(path.join(workDir, "research.json"), JSON.stringify({ ...res, customer_voice_raw: voice }, null, 2));
    return res;
  });
}

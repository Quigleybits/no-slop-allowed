import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import type { Browser, Page, Response } from "playwright-core";

/**
 * Headless-Chrome capture of a brand site: rendered text, real product images (lazy-loaded ones
 * included), computed brand colours, the web fonts actually used, and screenshots.
 * Uses the installed Google Chrome through playwright-core, so no browser download.
 */

export type SiteCapture = {
  title: string;
  meta: Record<string, string>;
  text: string; // visible text, ~8000 chars
  images: string[]; // absolute URLs of large content images, most prominent first
  logos: string[];
  colors: string[]; // dominant computed colours as #hex, most frequent first
  fonts: { family: string; url: string; weight?: string }[]; // web fonts used for headings/body
  screenshots: string[]; // local PNGs: mobile 1080x1920 above the fold, desktop 1440x900
  fontFile?: string; // local copy of the primary heading font (brand-font.<ext>)
  fontFamily?: string; // family name of the primary heading font
  errors?: string[];
};

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const TOTAL_MS = 25_000;
const MOBILE_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const DESKTOP_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// Common consent-manager roots. Hidden with CSS, never clicked.
const HIDE_CSS = `
#onetrust-consent-sdk, #onetrust-banner-sdk, .onetrust-pc-dark-filter, #CybotCookiebotDialog, #CybotCookiebotDialogBodyUnderlay,
#usercentrics-root, #usercentrics-cmp-ui, #didomi-host, .didomi-popup-open, .cc-window, .cc-banner, .cookie-banner, .cookie-consent,
#truste-consent-track, .truste_box_overlay, .truste_overlay, .osano-cm-window, #hs-eu-cookie-confirmation, .fc-consent-root,
#qc-cmp2-container, .qc-cmp2-container, #sp_message_container, [id^="sp_message_container"], .klaro, #cmpbox, #cmpbox2,
[id*="cookie-banner" i], [class*="cookie-banner" i], [id*="cookiebanner" i], [class*="cookiebanner" i],
[id*="cookie-consent" i], [class*="cookie-consent" i], [id*="consent-banner" i], [class*="consent-banner" i],
[aria-label*="cookie" i][role="dialog"], [aria-label*="consent" i][role="dialog"] { display: none !important; }
html, body { overflow: auto !important; }
`;

/** In-page: hide fixed overlays that cover a big part of the viewport (modals, banners), keep headers. */
function hideOverlays() {
  const vw = innerWidth, vh = innerHeight;
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("body *"))) {
    const cs = getComputedStyle(el);
    if (cs.position !== "fixed" && cs.position !== "sticky") continue;
    const tag = el.tagName.toLowerCase();
    const idc = `${el.id} ${el.className && typeof el.className === "string" ? el.className : ""}`.toLowerCase();
    if (/cookie|consent|gdpr|privacy|onetrust|newsletter|modal|popup|overlay|geo|locale|country/.test(idc) && !/header|nav/.test(tag)) {
      el.style.setProperty("display", "none", "important");
      continue;
    }
    const r = el.getBoundingClientRect();
    const cover = (Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0))) / (vw * vh);
    const isHeader = tag === "header" || tag === "nav" || el.querySelector("nav") != null || (r.top <= 1 && r.height < vh * 0.2);
    if (!isHeader && cover > 0.3 && (parseInt(cs.zIndex) || 0) >= 10) el.style.setProperty("display", "none", "important");
  }
  document.documentElement.style.setProperty("overflow", "auto", "important");
  document.body.style.setProperty("overflow", "auto", "important");
}

type PageData = {
  title: string;
  meta: Record<string, string>;
  text: string;
  images: { url: string; score: number }[];
  logos: string[];
  colors: { hex: string; w: number }[];
  families: { heading: string[]; headingWeight: string; body: string[]; other: string[] };
  loadedFaces: { family: string; weight: string; style: string }[];
  faceRules: { family: string; weight: string; style: string; src: string; base: string }[];
  sheets: string[]; // stylesheet hrefs whose rules we could not read (cross-origin)
};

/** In-page extraction. Self-contained: it is serialised into the page. */
function extract(): PageData {
  const vw = innerWidth, vh = innerHeight;
  const absu = (u: string | null | undefined) => {
    if (!u) return null;
    try {
      return new URL(u.trim(), location.href).toString();
    } catch {
      return null;
    }
  };
  const JUNK = /\.svg(\?|#|$)|sprite|favicon|icon[s]?[-_./]|[-_/]icon|pixel|tracking|spacer|blank\.|1x1|badge|flag|placeholder|loader|spinner|doubleclick|facebook\.com\/tr|google-analytics|googletagmanager|bat\.bing|\/ads?\//i;
  const largestFromSrcset = (ss: string | null) => {
    if (!ss) return null;
    let best: string | null = null, bestW = -1;
    for (const part of ss.split(/,\s+(?=\S)/)) {
      const [u, d] = part.trim().split(/\s+/);
      const w = d ? parseFloat(d) * (d.endsWith("x") ? 1000 : 1) : 1;
      if (u && w > bestW) (best = u), (bestW = w);
    }
    return best;
  };
  const imgs = new Map<string, number>();
  const add = (u: string | null, score: number) => {
    const a = absu(u);
    if (!a || a.startsWith("data:") || JUNK.test(a)) return;
    imgs.set(a, Math.max(imgs.get(a) ?? 0, score));
  };
  const docRect = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { w: r.width, h: r.height, top: r.top + scrollY, left: r.left };
  };
  const prominence = (r: { w: number; h: number; top: number }) => {
    if (r.w < 2 || r.h < 2) return 0;
    const area = Math.sqrt(r.w * r.h);
    const fold = r.top < vh ? 1.6 : r.top < vh * 3 ? 1.2 : 1;
    return area * fold;
  };

  const logos = new Set<string>();
  for (const img of Array.from(document.images)) {
    const r = docRect(img);
    const tag = `${img.alt} ${img.className} ${img.id} ${img.src}`.toLowerCase();
    const inHeader = !!img.closest("header, nav, [class*=header i], [class*=logo i]");
    if (/logo/.test(tag) || (inHeader && r.h < 120 && r.top < 200)) {
      const u = absu(img.currentSrc || img.src);
      if (u) logos.add(u);
      continue;
    }
    const nat = img.naturalWidth && img.naturalHeight ? Math.min(img.naturalWidth, img.naturalHeight) : 0;
    if (nat && nat < 150) continue;
    if (!nat && Math.min(r.w, r.h) < 120) continue;
    const pic = img.closest("picture");
    let best = largestFromSrcset(img.getAttribute("srcset") || img.getAttribute("data-srcset"));
    if (pic) {
      for (const s of Array.from(pic.querySelectorAll("source"))) {
        if ((s.getAttribute("type") || "").includes("svg")) continue;
        const c = largestFromSrcset(s.getAttribute("srcset") || s.getAttribute("data-srcset"));
        if (c && !best) best = c;
      }
    }
    const src = best || img.currentSrc || img.getAttribute("data-src") || img.getAttribute("data-lazy-src") || img.src;
    add(src, prominence(r) + Math.sqrt(nat * nat) * 0.5);
  }
  for (const v of Array.from(document.querySelectorAll("video[poster]"))) add(v.getAttribute("poster"), prominence(docRect(v)) * 0.9);

  // CSS background images on big elements.
  const all = Array.from(document.querySelectorAll<HTMLElement>("body *")).slice(0, 4000);
  for (const el of all) {
    const bg = getComputedStyle(el).backgroundImage;
    if (!bg || bg === "none" || !bg.includes("url(")) continue;
    const r = docRect(el);
    if (Math.min(r.w, r.h) < 150) continue;
    for (const m of bg.matchAll(/url\(["']?([^"')]+)["']?\)/g)) add(m[1], prominence(r) * 0.9);
  }

  const meta: Record<string, string> = {};
  for (const m of Array.from(document.querySelectorAll("meta[content]"))) {
    const k = (m.getAttribute("property") || m.getAttribute("name") || m.getAttribute("itemprop") || "").toLowerCase();
    if (k && !(k in meta)) meta[k] = m.getAttribute("content") || "";
  }
  for (const k of ["og:image", "og:image:url", "og:image:secure_url", "twitter:image", "twitter:image:src"]) if (meta[k]) add(meta[k], 700);
  for (const l of Array.from(document.querySelectorAll("link[rel~=icon], link[rel=apple-touch-icon]"))) {
    const u = absu(l.getAttribute("href"));
    if (u) logos.add(u);
  }

  // Colours: weighted counts over key elements and big painted areas.
  const toHex = (c: string) => {
    const m = c.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?/);
    if (!m) return null;
    let a = m[4] === undefined ? 1 : parseFloat(m[4]);
    if (m[4]?.endsWith("%")) a /= 100;
    if (a < 0.5) return null;
    return "#" + [m[1], m[2], m[3]].map((x) => Math.round(+x).toString(16).padStart(2, "0")).join("");
  };
  const colors = new Map<string, number>();
  const addC = (c: string, w: number) => {
    const h = toHex(c);
    if (h) colors.set(h, (colors.get(h) ?? 0) + w);
  };
  const keySel = "html, body, header, nav, footer, main, h1, h2, h3, a, button, [role=button], [class*=btn], [class*=button], input[type=submit]";
  for (const el of Array.from(document.querySelectorAll<HTMLElement>(keySel)).slice(0, 600)) {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (r.width === 0 && el !== document.body && el !== document.documentElement) continue;
    const tag = el.tagName.toLowerCase();
    const bgW = tag === "body" || tag === "html" ? 30 : /header|nav|footer/.test(tag) ? 12 : tag === "button" || /btn|button/.test(String(el.className)) ? 6 : 2;
    addC(cs.backgroundColor, bgW);
    addC(cs.color, tag === "body" ? 15 : /h1|h2|h3/.test(tag) ? 4 : 1.5);
    if (tag === "button" || /btn|button/.test(String(el.className))) addC(cs.borderColor, 1);
  }
  for (const el of all) {
    const r = el.getBoundingClientRect();
    if (r.width * r.height < vw * vh * 0.08) continue;
    addC(getComputedStyle(el).backgroundColor, Math.min(20, (r.width * r.height) / (vw * vh) * 6));
  }

  // Fonts.
  const fam = (el: Element | null) =>
    el ? getComputedStyle(el).fontFamily.split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter((s) => s && !/^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-\w+|-apple-system|BlinkMacSystemFont|inherit|initial)$/i.test(s)) : [];
  let headEl: Element | null = document.querySelector("h1");
  if (!headEl || !headEl.getBoundingClientRect().width) {
    let bestSize = 0;
    for (const el of Array.from(document.querySelectorAll("h1, h2, h3, [class*=title i], [class*=headline i], [class*=heading i]")).slice(0, 200)) {
      const s = parseFloat(getComputedStyle(el).fontSize);
      if (el.getBoundingClientRect().width && s > bestSize) (bestSize = s), (headEl = el);
    }
  }
  const bodyEl = document.querySelector("main p, article p, p") || document.body;
  const other = new Set<string>();
  for (const el of Array.from(document.querySelectorAll("button, nav a, h2, h3")).slice(0, 50)) for (const f of fam(el)) other.add(f);
  const loadedFaces: PageData["loadedFaces"] = [];
  document.fonts.forEach((f) => {
    if (f.status === "loaded") loadedFaces.push({ family: f.family.replace(/^["']|["']$/g, ""), weight: f.weight, style: f.style });
  });
  const faceRules: PageData["faceRules"] = [];
  const sheets: string[] = [];
  const walk = (rules: CSSRuleList, base: string) => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSFontFaceRule) {
        const st = rule.style;
        faceRules.push({
          family: st.getPropertyValue("font-family").trim().replace(/^["']|["']$/g, ""),
          weight: st.getPropertyValue("font-weight").trim() || "400",
          style: st.getPropertyValue("font-style").trim() || "normal",
          src: st.getPropertyValue("src"),
          base,
        });
      } else if ((rule as CSSGroupingRule).cssRules) walk((rule as CSSGroupingRule).cssRules, base);
      else if (rule instanceof CSSImportRule && rule.styleSheet) {
        try {
          walk(rule.styleSheet.cssRules, rule.styleSheet.href || base);
        } catch {
          if (rule.styleSheet.href) sheets.push(rule.styleSheet.href);
        }
      }
    }
  };
  for (const sh of Array.from(document.styleSheets)) {
    try {
      walk(sh.cssRules, sh.href || location.href);
    } catch {
      if (sh.href) sheets.push(sh.href);
    }
  }

  return {
    title: document.title,
    meta,
    text: (document.body?.innerText || "").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim().slice(0, 8000),
    images: [...imgs].map(([url, score]) => ({ url, score })),
    logos: [...logos],
    colors: [...colors].map(([hex, w]) => ({ hex, w })),
    families: { heading: fam(headEl), headingWeight: headEl ? getComputedStyle(headEl).fontWeight : "400", body: fam(bodyEl), other: [...other] },
    loadedFaces,
    faceRules,
    sheets,
  };
}

/** Ask image CDNs for a bigger rendition than the thumbnail the layout happened to request. */
function upgradeImageUrl(u: string): string {
  try {
    const url = new URL(u);
    if (/cdn\.shopify\.com$/.test(url.hostname) || url.pathname.includes("/cdn/shop/")) {
      for (const k of ["width", "height"]) if (url.searchParams.has(k) && Number(url.searchParams.get(k)) < 1600) url.searchParams.set(k, "1600");
      return url.toString();
    }
  } catch {}
  return u;
}

const norm = (f: string) => f.toLowerCase().replace(/["']/g, "").trim();

function parseSrc(src: string, base: string): { url: string; format: string }[] {
  const out: { url: string; format: string }[] = [];
  for (const m of src.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)(?:\s*format\(\s*["']?([^"')]+)["']?\s*\))?/g)) {
    let url = m[1];
    if (!url.startsWith("data:")) {
      try {
        url = new URL(url, base).toString();
      } catch {
        continue;
      }
    }
    const ext = url.startsWith("data:") ? "" : (new URL(url).pathname.match(/\.(woff2|woff|ttf|otf)$/i)?.[1] ?? "").toLowerCase();
    const format = (m[2] ?? "").toLowerCase().replace("truetype", "ttf").replace("opentype", "otf") || ext;
    out.push({ url, format });
  }
  return out;
}

function parseCssFaces(css: string, base: string): PageData["faceRules"] {
  const out: PageData["faceRules"] = [];
  for (const m of css.matchAll(/@font-face\s*\{([^}]*)\}/gi)) {
    const body = m[1];
    const get = (p: string) => body.match(new RegExp(`(?:^|;|\\s)${p}\\s*:\\s*([^;]+)`, "i"))?.[1]?.trim() ?? "";
    out.push({ family: get("font-family").replace(/^["']|["']$/g, ""), weight: get("font-weight") || "400", style: get("font-style") || "normal", src: get("src"), base });
  }
  return out;
}

// For a local file we prefer formats every tool reads (ffmpeg/freetype, Remotion, browsers).
const FORMAT_RANK: Record<string, number> = { woff2: 4, woff: 3, ttf: 5, otf: 5 };

function pickFonts(data: PageData[], cssBodies: { url: string; text: string }[], loadedFontUrls: Set<string>) {
  const rules = [...data.flatMap((d) => d.faceRules), ...cssBodies.flatMap((c) => parseCssFaces(c.text, c.url))];
  const d0 = data[0];
  const used = [...(d0?.families.heading ?? []), ...(d0?.families.body ?? []), ...(d0?.families.other ?? [])];
  const loadedFam = new Set(data.flatMap((d) => d.loadedFaces.map((f) => norm(f.family))));
  const families: string[] = [];
  for (const f of used) if (!families.some((x) => norm(x) === norm(f)) && (loadedFam.has(norm(f)) || rules.some((r) => norm(r.family) === norm(f)))) families.push(f);

  const fonts: { family: string; url: string; weight?: string; style: string; rank: number; loaded: boolean }[] = [];
  const seen = new Set<string>();
  for (const f of families) {
    for (const r of rules.filter((r) => norm(r.family) === norm(f))) {
      const srcs = parseSrc(r.src, r.base).filter((s) => FORMAT_RANK[s.format] || s.url.startsWith("data:font") || s.url.startsWith("data:application"));
      if (!srcs.length) continue;
      const best = srcs.sort((a, b) => (FORMAT_RANK[b.format] ?? 1) - (FORMAT_RANK[a.format] ?? 1))[0];
      const key = `${norm(f)}|${r.weight}|${r.style}`;
      if (seen.has(key)) continue;
      seen.add(key);
      fonts.push({ family: f, url: best.url, weight: r.weight, style: r.style, rank: FORMAT_RANK[best.format] ?? 1, loaded: srcs.some((s) => loadedFontUrls.has(s.url)) });
    }
  }
  // Nothing matched (fonts injected by JS, or unreadable CSS): fall back to the font files the page loaded.
  if (!fonts.length) {
    for (const u of loadedFontUrls) {
      const name = decodeURIComponent(new URL(u).pathname.split("/").pop() ?? "").replace(/\.(woff2?|ttf|otf)$/i, "");
      fonts.push({ family: name, url: u, style: "normal", rank: 1, loaded: true });
    }
  }
  const heading = d0?.families.heading.find((f) => fonts.some((x) => norm(x.family) === norm(f)));
  const hw = parseInt(d0?.families.headingWeight ?? "400") || 400;
  const wDist = (w?: string) => Math.abs((parseInt(w ?? "400") || 400) - hw);
  const primary = heading
    ? fonts
        .filter((x) => norm(x.family) === norm(heading))
        .sort((a, b) => Number(a.style !== "normal") - Number(b.style !== "normal") || wDist(a.weight) - wDist(b.weight) || Number(b.loaded) - Number(a.loaded))[0]
    : fonts[0];
  return { fonts: fonts.map(({ family, url, weight }) => (weight ? { family, url, weight } : { family, url })), primary };
}

async function downloadFont(url: string, referer: string, outDir: string, ms: number): Promise<string | undefined> {
  let buf: Buffer;
  let ext = "";
  if (url.startsWith("data:")) {
    const m = url.match(/^data:([^;,]+)?(;base64)?,(.*)$/s);
    if (!m) return;
    buf = m[2] ? Buffer.from(m[3], "base64") : Buffer.from(decodeURIComponent(m[3]));
    ext = /woff2/.test(m[1] ?? "") ? "woff2" : /woff/.test(m[1] ?? "") ? "woff" : /otf|opentype/.test(m[1] ?? "") ? "otf" : "ttf";
  } else {
    const r = await fetch(url, { headers: { "User-Agent": DESKTOP_UA, Referer: referer, Origin: new URL(referer).origin }, signal: AbortSignal.timeout(ms) });
    if (!r.ok) return;
    const len = Number(r.headers.get("content-length") ?? 0);
    if (len > 2_000_000) return;
    buf = Buffer.from(await r.arrayBuffer());
    ext = new URL(url).pathname.match(/\.(woff2|woff|ttf|otf)$/i)?.[1]?.toLowerCase() ?? "";
  }
  if (buf.length > 2_000_000 || buf.length < 1000) return;
  // Trust the magic bytes over the URL.
  const sig = buf.subarray(0, 4).toString("latin1");
  ext = sig === "wOF2" ? "woff2" : sig === "wOFF" ? "woff" : sig === "OTTO" ? "otf" : buf.readUInt32BE(0) === 0x00010000 || sig === "true" ? "ttf" : ext;
  if (!ext) return;
  const file = path.join(outDir, `brand-font.${ext}`);
  fs.writeFileSync(file, buf);
  return file;
}

async function settle(page: Page, ms: number) {
  await page.waitForLoadState("networkidle", { timeout: ms }).catch(() => {});
}

async function scrollThrough(page: Page, steps: number, deadline: number) {
  for (let i = 1; i <= steps && Date.now() < deadline; i++) {
    await page.evaluate((k) => window.scrollTo(0, innerHeight * k * 0.9), i).catch(() => {});
    await page.waitForTimeout(250);
  }
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
  await page.waitForTimeout(250);
}

export async function captureSite(url: string, outDir: string): Promise<SiteCapture> {
  fs.mkdirSync(outDir, { recursive: true });
  const t0 = Date.now();
  const deadline = t0 + TOTAL_MS;
  const left = () => deadline - Date.now();
  const errors: string[] = [];
  const out: SiteCapture = { title: "", meta: {}, text: "", images: [], logos: [], colors: [], fonts: [], screenshots: [], errors };
  const pages: PageData[] = [];
  const cssBodies: { url: string; text: string }[] = [];
  const loadedFontUrls = new Set<string>();
  let browser: Browser | null = null;
  let finished = false;

  const listen = (page: Page) =>
    page.on("response", (r: Response) => {
      const t = r.request().resourceType();
      if (t === "font" && r.ok()) loadedFontUrls.add(r.url());
      else if (t === "stylesheet" && r.ok() && cssBodies.length < 40)
        r.text().then((text) => text.includes("@font-face") && cssBodies.push({ url: r.url(), text })).catch(() => {});
    });

  const merge = () => {
    const imgScore = new Map<string, number>();
    for (const p of pages) for (const i of p.images.map((x) => ({ ...x, url: upgradeImageUrl(x.url) }))) imgScore.set(i.url, Math.max(imgScore.get(i.url) ?? 0, i.score));
    const colorW = new Map<string, number>();
    for (const p of pages) for (const c of p.colors) colorW.set(c.hex, (colorW.get(c.hex) ?? 0) + c.w);
    // Fold near-identical colours into the heavier one.
    const cols: { hex: string; w: number; rgb: number[] }[] = [];
    for (const [hex, w] of [...colorW].sort((a, b) => b[1] - a[1])) {
      const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
      const near = cols.find((c) => Math.hypot(c.rgb[0] - rgb[0], c.rgb[1] - rgb[1], c.rgb[2] - rgb[2]) < 18);
      if (near) near.w += w;
      else cols.push({ hex, w, rgb });
    }
    const p0 = pages[0];
    if (p0) {
      out.title = p0.title;
      out.meta = Object.assign({}, ...pages.slice().reverse().map((p) => p.meta));
      out.text = pages.map((p) => p.text).sort((a, b) => b.length - a.length)[0] ?? "";
    }
    out.images = [...imgScore].sort((a, b) => b[1] - a[1]).map(([u]) => u).slice(0, 40);
    out.logos = [...new Set(pages.flatMap((p) => p.logos))].slice(0, 6);
    out.colors = cols.sort((a, b) => b.w - a.w).map((c) => c.hex).slice(0, 10);
  };

  const pass = async (kind: "mobile" | "desktop") => {
    const ctx = await browser!.newContext(
      kind === "mobile"
        ? { viewport: { width: 360, height: 640 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, userAgent: MOBILE_UA, locale: "en-GB" }
        : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, userAgent: DESKTOP_UA, locale: "en-GB" },
    );
    try {
      await ctx.addInitScript((css) => {
        const put = () => {
          if (document.getElementById("__nsa_hide")) return;
          const s = document.createElement("style");
          s.id = "__nsa_hide";
          s.textContent = css;
          (document.head || document.documentElement).appendChild(s);
        };
        document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", put) : put();
      }, HIDE_CSS);
      const page = await ctx.newPage();
      listen(page);
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: Math.max(3000, Math.min(15_000, left() - 4000)) });
      await settle(page, Math.min(kind === "mobile" ? 5000 : 3000, Math.max(500, left() - 6000)));
      await page.keyboard.press("Escape").catch(() => {});
      await page.evaluate(hideOverlays).catch(() => {});
      await page.waitForTimeout(300);
      const shot = path.join(outDir, `site-${kind}.png`);
      await page.screenshot({ path: shot, timeout: 5000 }).then(() => out.screenshots.push(shot)).catch((e) => errors.push(`${kind} screenshot: ${e.message}`));
      await scrollThrough(page, kind === "mobile" ? 8 : 4, Math.min(deadline - 3000, Date.now() + (kind === "mobile" ? 3500 : 2000)));
      await page.evaluate(hideOverlays).catch(() => {});
      await settle(page, Math.min(1500, Math.max(200, left() - 3000)));
      const data = await page.evaluate(extract);
      pages.push(data);
      merge();
    } finally {
      await ctx.close().catch(() => {});
    }
  };

  const work = (async () => {
    browser = await chromium.launch({ executablePath: CHROME, headless: true });
    try {
      await pass("mobile");
    } catch (e: any) {
      errors.push(`mobile: ${e.message?.split("\n")[0]}`);
    }
    // Desktop pass and the font download in parallel.
    const fontJob = (async () => {
      const { fonts, primary } = pickFonts(pages, cssBodies, loadedFontUrls);
      out.fonts = fonts;
      if (primary) {
        out.fontFamily = primary.family;
        const f = await downloadFont(primary.url, url, outDir, Math.max(1000, Math.min(8000, left() - 500))).catch((e) => void errors.push(`font: ${e.message}`));
        if (f) out.fontFile = f;
      }
    })();
    if (left() > 9000) {
      try {
        await pass("desktop");
      } catch (e: any) {
        errors.push(`desktop: ${e.message?.split("\n")[0]}`);
      }
    }
    await fontJob;
    // Desktop may have surfaced the font CSS the mobile pass missed.
    if (!out.fontFile && left() > 1500) {
      const { fonts, primary } = pickFonts(pages, cssBodies, loadedFontUrls);
      if (fonts.length) out.fonts = fonts;
      if (primary) {
        out.fontFamily = primary.family;
        const f = await downloadFont(primary.url, url, outDir, Math.max(800, left() - 300)).catch(() => undefined);
        if (f) out.fontFile = f;
      }
    }
  })().catch((e: any) => errors.push(e.message?.split("\n")[0] ?? String(e)));

  let timer: NodeJS.Timeout | undefined;
  await Promise.race([work, new Promise((r) => (timer = setTimeout(r, TOTAL_MS)))]);
  clearTimeout(timer);
  if (!finished && Date.now() >= deadline) errors.push(`overall timeout ${TOTAL_MS / 1000}s; returning partial data`);
  finished = true;
  await (browser as Browser | null)?.close().catch(() => {});
  merge();
  return { ...out, images: [...out.images], screenshots: [...out.screenshots], fonts: [...out.fonts], errors: errors.length ? [...errors] : undefined };
}

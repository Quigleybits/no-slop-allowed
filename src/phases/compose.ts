// Primary assembly path: Remotion (code-driven motion design) + whisper word timings + beat sync + product cutouts.
// Falls back to the ffmpeg assembler in assemble.ts if anything here throws.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { Trace, note } from "../lib/trace.ts";
import { transcribeWords, detectBeats, cutout } from "../lib/pytools.ts";
import { renderRemotion, type RenderProps, type RenderShot, type RenderWord } from "./render-remotion.ts";
import type { Plan } from "./plan.ts";
import type { Assets } from "./generate.ts";
import type { Research } from "./research.ts";

const END_S = 2.5;

// Per-look colour grade (CSS filter) so every generated clip sits in one world.
const GRADES: Record<string, string> = {
  portra_daylight: "contrast(1.02) saturate(0.95) sepia(0.08) brightness(1.02)",
  cinestill_night: "contrast(1.06) saturate(1.05) hue-rotate(-4deg)",
  super16_doc: "contrast(1.04) saturate(0.88) sepia(0.1)",
  flash_y2k: "contrast(1.04) saturate(1.08)",
  studio_product: "contrast(1.03) saturate(1.02)",
  golden_hour_sport: "contrast(1.04) saturate(1.06) sepia(0.08)",
  phone_real: "contrast(1.01) saturate(1.02)",
  pastel_symmetry: "contrast(0.97) saturate(0.9) brightness(1.03)",
  noir_macro: "contrast(1.1) saturate(0.95) brightness(0.96)",
  office_fluoro: "saturate(0.9) hue-rotate(5deg)",
};

function ff(args: string[], cwd: string) {
  execFileSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", ...args], { cwd, stdio: ["ignore", "ignore", "pipe"] });
}

function lum(h: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** WCAG contrast; if the plan's text colour is hard to read on its background, use black or white instead. */
function readableFg(fg: string, bg: string) {
  const [a, b] = [lum(fg), lum(bg)];
  const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  return ratio >= 4.5 ? fg : lum(bg) > 0.4 ? "#0a0a0a" : "#ffffff";
}

function hex(h: string | undefined, d: string) {
  return /^#[0-9a-fA-F]{6}$/.test(h ?? "") ? h! : d;
}

/** Speech (on-camera dialogue + voiceover) on one bus; music ducks under it; -14 LUFS. */
function mixAudio(plan: Plan, a: Assets, starts: number[], total: number, dir: string, out: string) {
  const inputs: string[] = ["-f", "lavfi", "-t", String(total), "-i", "anullsrc=r=48000:cl=stereo"];
  const parts: string[] = [];
  const speech: string[] = ["[0:a]"];
  let n = 1;
  a.shots.forEach((sa, i) => {
    const d = sa.shot.duration_s;
    const at = Math.round(starts[i] * 1000);
    if (sa.shot.type === "talking" && sa.clip?.hasAudio && !sa.fallback) {
      inputs.push("-i", sa.clip.local);
      parts.push(`[${n}:a]aresample=48000,atrim=0:${d},afade=t=out:st=${Math.max(0, d - 0.08)}:d=0.08,adelay=${at}:all=1[t${n}]`);
      speech.push(`[t${n}]`);
      n++;
    }
    if (sa.vo) {
      inputs.push("-i", sa.vo.local);
      parts.push(`[${n}:a]aresample=48000,adelay=${at + 150}:all=1,volume=1.15[v${n}]`);
      speech.push(`[v${n}]`);
      n++;
    }
  });
  parts.push(`${speech.join("")}amix=inputs=${speech.length}:normalize=0:duration=first[speech]`);
  let last = "[speech]";
  if (a.music) {
    inputs.push("-i", a.music.local);
    const hasSpeech = speech.length > 1;
    const talkingHead = a.shots.some((x) => x.shot.type === "talking" && x.clip?.hasAudio && !x.fallback);
    // Under a creator talking, music sits way back like a sound picked in-app; otherwise it carries the piece.
    const vol = talkingHead ? Math.min(0.18, plan.music?.volume ?? 0.15) : hasSpeech ? Math.min(0.5, Math.max(0.12, plan.music?.volume ?? 0.25)) : 0.9;
    parts.push(`[speech]asplit=2[sp1][sp2]`);
    parts.push(`[${n}:a]aresample=48000,atrim=0:${total},afade=t=out:st=${Math.max(0, total - 1.2)}:d=1.2,volume=${vol}[mus]`);
    parts.push(`[mus][sp2]sidechaincompress=threshold=0.02:ratio=10:attack=15:release=350[duck]`);
    parts.push(`[sp1][duck]amix=inputs=2:normalize=0:duration=first[mix]`);
    last = "[mix]";
  }
  parts.push(`${last}loudnorm=I=-14:TP=-1.5:LRA=11[aout]`);
  ff([...inputs, "-filter_complex", parts.join(";"), "-map", "[aout]", "-t", String(total), "-c:a", "aac", "-b:a", "192k", out], dir);
}

/** Words that were actually spoken, timed on the final timeline. Falls back to evenly spread script words. */
async function captionWords(a: Assets, starts: number[]): Promise<RenderWord[]> {
  const jobs = a.shots.flatMap((sa, i) => {
    const s0 = starts[i], d = sa.shot.duration_s;
    const out: Promise<RenderWord[]>[] = [];
    if (sa.shot.type === "talking" && sa.shot.dialogue) {
      out.push(
        (sa.clip?.hasAudio && !sa.fallback ? transcribeWords(sa.clip.local) : Promise.resolve([])).then((w) =>
          w.length ? w.filter((x) => x.start < d).map((x) => ({ text: x.text.trim(), start: s0 + x.start, end: s0 + Math.min(x.end, d) })) : spread(sa.shot.dialogue!, s0 + 0.3, s0 + Math.min(d - 0.2, 0.3 + sa.shot.dialogue!.split(/\s+/).length / 2.6)),
        ),
      );
    }
    if (sa.vo && sa.shot.vo) {
      const off = s0 + 0.15;
      out.push(transcribeWords(sa.vo.local).then((w) => (w.length ? w.map((x) => ({ text: x.text.trim(), start: off + x.start, end: off + x.end })) : spread(sa.shot.vo!, off, off + sa.vo!.duration))));
    }
    return out;
  });
  return (await Promise.all(jobs)).flat().filter((w) => w.text).sort((p, q) => p.start - q.start);
}

function spread(text: string, from: number, to: number): RenderWord[] {
  const words = text.replace(/\[[^\]]+\]/g, "").split(/\s+/).filter(Boolean);
  const step = (to - from) / Math.max(1, words.length);
  return words.map((t, i) => ({ text: t, start: from + i * step, end: from + (i + 1) * step }));
}

export async function compose(plan: Plan, a: Assets, r: Research, trace: Trace, workDir: string, outFile: string): Promise<string> {
  return trace.step("compose-remotion", { phase: "assemble", model: "remotion + whisper + librosa + rembg" }, async (st) => {
    const assetsDir = path.join(workDir, "assets");
    const dir = path.join(workDir, "edit");
    fs.mkdirSync(dir, { recursive: true });
    const starts: number[] = [];
    let t = 0;
    for (const sa of a.shots) {
      starts.push(t);
      t += sa.shot.duration_s;
    }
    const total = t + END_S;

    // Stage files Remotion will serve (everything must live inside assetsDir).
    const stage = (file: string | undefined, name: string) => {
      if (!file || !fs.existsSync(file)) return undefined;
      const dest = path.join(assetsDir, name);
      if (path.resolve(file) !== path.resolve(dest)) fs.copyFileSync(file, dest);
      return name;
    };

    // Software products: screenshots of a UI must not be "cut out" (rembg turns them to haze); show them as screens.
    const software = /\b(app|software|saas|platform|notepad|notes|ai tool|web ?app|extension|api|dashboard|tool)\b/i.test(`${r.category} ${r.product}`);
    const [words, beats, cutouts] = await Promise.all([
      plan.captions === "none" ? Promise.resolve([] as RenderWord[]) : captionWords(a, starts),
      a.music ? detectBeats(a.music.local) : Promise.resolve({ bpm: 0, beats: [] as number[], onsets: [] as number[] }),
      Promise.all(
        a.shots.map((sa) => (!software && sa.shot.type === "product" && sa.keyframe && sa.realPhoto ? cutout(sa.keyframe.local, path.join(assetsDir, `${sa.shot.id}-cut.png`)) : Promise.resolve(null))),
      ),
    ]);
    note(`captions: ${words.length} words; beats: ${beats.beats.length} (bpm ${Math.round(beats.bpm)}); cutouts: ${cutouts.filter(Boolean).length}`);

    // Keep the opening question/hook on screen across the people shots until the product turn,
    // the way vox-pop and silent-UGC videos do (it used to vanish after shot 1).
    const persistent: (string | undefined)[] = [];
    let carry: string | undefined;
    for (const sa of a.shots) {
      const t = sa.shot.type;
      if (t === "product" || t === "type") carry = undefined;
      else if (sa.shot.on_screen_text) carry = sa.shot.on_screen_text;
      persistent.push(t === "product" || t === "type" ? sa.shot.on_screen_text : carry);
    }
    const shots: RenderShot[] = a.shots.map((sa, i) => {
      const s = sa.shot;
      const hookStyle = plan.format === "silent_ugc" || s.type === "reaction";
      const base = {
        id: s.id, start: starts[i], duration: s.duration_s,
        overlayText: s.type !== "type" ? persistent[i] || undefined : undefined,
        overlayStyle: (hookStyle ? "hook" : "label") as "hook" | "label",
      };
      if (s.type === "type" || (!sa.clip && !sa.keyframe)) return { ...base, kind: "type", text: s.on_screen_text || s.vo || "" };
      if (sa.clip && !sa.fallback) return { ...base, kind: "video", src: stage(sa.clip.local, `${s.id}-clip.mp4`), punchIn: s.type === "talking" && s.duration_s > 2.2 };
      const still = stage(sa.keyframe!.local, `${s.id}-still${path.extname(sa.keyframe!.local) || ".jpg"}`);
      const cut = cutouts[i] ? path.basename(cutouts[i]!) : undefined;
      const plate = sa.plate ? stage(sa.plate.local, `${s.id}-plate.jpg`) : undefined;
      return { ...base, kind: s.type === "product" ? "product" : "still", src: still, cutout: cut, plate, screen: software && s.type === "product" && !!sa.realPhoto, motion: s.motion ?? (s.type === "product" ? "parallax" : "push-in") };
    });

    const ty = plan.type_style ?? ({} as Plan["type_style"]);
    const props: RenderProps = {
      fps: 30, width: 1080, height: 1920, durationSec: total,
      brand: {
        name: r.brand, line: plan.end_card?.line ?? "", cta: plan.end_card?.cta ?? "",
        bg: hex(ty.bg, "#111111"), fg: readableFg(hex(ty.fg, "#ffffff"), hex(ty.bg, "#111111")), accent: hex(ty.accent, "#ffcc00"),
        fontFile: stage(r.brand_font_file, `brand-font${path.extname(r.brand_font_file ?? "") || ".woff2"}`),
        fontFamily: r.brand_font_family,
      },
      captions: { style: plan.captions, words },
      beats: beats.beats,
      shots,
      endCard: { start: t, duration: END_S },
      grain: !["studio_product"].includes(plan.look_id),
      grade: GRADES[plan.look_id] ?? GRADES.portra_daylight,
      whips: !["ugc_creator", "reply_to_comment", "silent_ugc", "street_interview"].includes(plan.format),
    };
    fs.writeFileSync(path.join(dir, "props.json"), JSON.stringify(props, null, 2));

    const audio = path.join(dir, "mix.m4a");
    const silent = path.join(dir, "silent.mp4");
    await Promise.all([Promise.resolve().then(() => mixAudio(plan, a, starts, total, dir, audio)), renderRemotion(props, assetsDir, silent)]);
    ff(["-i", silent, "-i", audio, "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "copy", "-shortest", "-movflags", "+faststart", path.resolve(outFile)], dir);
    st.outputs = { file: outFile, duration_s: total, words: words.length, beats: beats.beats.length, cutouts: cutouts.filter(Boolean).length, props: path.join(dir, "props.json") };
    return outFile;
  });
}

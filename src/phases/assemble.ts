import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { Trace, note } from "../lib/trace.ts";
import type { Plan } from "./plan.ts";
import type { Assets } from "./generate.ts";
import type { Research } from "./research.ts";

const W = 1080, H = 1920, FPS = 30;
const END_S = 2.5;
const FONTS_DIR = "/System/Library/Fonts/Supplemental";
const FONT: Record<string, string> = { bold: "Arial Black", serif: "Georgia", mono: "Courier New", rounded: "Arial Rounded MT Bold" };

function ff(args: string[], cwd: string) {
  execFileSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", ...args], { cwd, stdio: ["ignore", "ignore", "pipe"] });
}

/** #rrggbb → ASS &HAABBGGRR */
function assColor(hex: string, alpha = "00") {
  const h = (hex || "#ffffff").replace("#", "").padEnd(6, "0").slice(0, 6);
  return `&H${alpha}${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}`.toUpperCase();
}

function ts(t: number) {
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return `${h}:${String(m).padStart(2, "0")}:${s.toFixed(2).padStart(5, "0")}`;
}

function esc(t: string) {
  return t.replace(/\\/g, "").replace(/[{}]/g, "").replace(/\n/g, "\\N");
}

function safeHex(h: string | undefined, d: string) {
  return /^#[0-9a-fA-F]{6}$/.test(h ?? "") ? h! : d;
}

function buildAss(plan: Plan, a: Assets, starts: number[], total: number, r: Research): string {
  const ty = plan.type_style ?? ({} as Plan["type_style"]);
  const bg = safeHex(ty.bg, "#111111"), fg = safeHex(ty.fg, "#ffffff"), accent = safeHex(ty.accent, "#ffcc00");
  const typeFont = FONT[ty.font] ?? "Arial Black";
  const cap = plan.captions;
  const capStyle =
    cap === "doc"
      ? `Style: Cap,Georgia,54,&H00FFFFFF,&H00FFFFFF,&H00000000,&H96000000,0,1,0,0,100,100,0,0,1,0,3,2,90,90,260,1`
      : cap === "minimal"
        ? `Style: Cap,Futura,58,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,1,0,0,0,100,100,0,0,1,3,0,2,90,90,300,1`
        : `Style: Cap,Arial Black,80,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,1,0,0,0,100,100,0,0,1,7,0,2,70,70,560,1`;
  const lines: string[] = [];
  const ev = (st: string, s: number, e: number, txt: string) => lines.push(`Dialogue: 0,${ts(s)},${ts(e)},${st},,0,0,0,,${txt}`);

  a.shots.forEach((sa, i) => {
    const s0 = starts[i], d = sa.shot.duration_s;
    const shot = sa.shot;
    if (shot.type === "type") {
      ev("Type", s0, s0 + d, `{\\fad(120,80)\\fscx92\\fscy92\\t(0,180,\\fscx100\\fscy100)}${esc(shot.on_screen_text || shot.vo || "")}`);
    } else if (shot.on_screen_text) {
      ev("Overlay", s0 + 0.1, s0 + d, `{\\fad(100,100)}${esc(shot.on_screen_text)}`);
    }
    if (cap === "none") return;
    // Captions for speech: talking-shot dialogue and voiceover, chunked and spread across the spoken time.
    const speech: { text: string; from: number; to: number }[] = [];
    if (shot.type === "talking" && shot.dialogue) {
      const words = shot.dialogue.split(/\s+/).length;
      speech.push({ text: shot.dialogue, from: s0 + 0.3, to: s0 + Math.min(d - 0.2, 0.3 + words / 2.6) });
    }
    if (shot.vo && sa.vo && shot.type !== "type") speech.push({ text: shot.vo, from: s0 + 0.15, to: s0 + 0.15 + sa.vo.duration });
    for (const sp of speech) {
      const words = sp.text.replace(/\[[^\]]+\]/g, "").split(/\s+/).filter(Boolean);
      const per = cap === "tiktok" ? 3 : 7;
      const chunks: string[] = [];
      for (let k = 0; k < words.length; k += per) chunks.push(words.slice(k, k + per).join(" "));
      const step = (sp.to - sp.from) / Math.max(1, chunks.length);
      chunks.forEach((c, k) => {
        const fx = cap === "tiktok" ? "{\\fscx85\\fscy85\\t(0,90,\\fscx100\\fscy100)}" : "{\\fad(80,80)}";
        ev("Cap", sp.from + k * step, sp.from + (k + 1) * step, fx + esc(cap === "tiktok" ? c.toUpperCase() : c));
      });
    }
  });
  const endAt = total - END_S;
  ev("EndBrand", endAt, total, `{\\fad(200,0)}${esc(r.brand)}`);
  ev("EndLine", endAt + 0.25, total, `{\\fad(250,0)}${esc(plan.end_card?.line ?? "")}`);
  ev("EndCta", endAt + 0.6, total, `{\\fad(250,0)}${esc(plan.end_card?.cta ?? "")}`);

  return `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
${capStyle}
Style: Overlay,${typeFont},64,${assColor(bg)},${assColor(bg)},${assColor(accent)},${assColor(accent)},1,0,0,0,100,100,0,0,3,18,0,8,80,80,260,1
Style: Type,${typeFont},118,${assColor(fg)},${assColor(fg)},${assColor(bg)},&H00000000,1,0,0,0,100,100,-2,0,1,0,0,5,90,90,0,1
Style: EndBrand,${typeFont},120,${assColor(fg)},${assColor(fg)},${assColor(bg)},&H00000000,1,0,0,0,100,100,0,0,1,0,0,5,80,80,0,1
Style: EndLine,${typeFont},54,${assColor(fg)},${assColor(fg)},${assColor(bg)},&H00000000,0,0,0,0,100,100,0,0,1,0,0,2,90,90,760,1
Style: EndCta,${typeFont},46,${assColor(bg)},${assColor(bg)},${assColor(accent)},${assColor(accent)},1,0,0,0,100,100,0,0,3,16,0,2,90,90,600,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${lines.join("\n")}
`;
}

export async function assemble(plan: Plan, a: Assets, r: Research, trace: Trace, workDir: string, outFile: string): Promise<string> {
  return trace.step("assemble", { phase: "assemble", model: "ffmpeg", inputs: { shots: a.shots.map((s) => ({ id: s.shot.id, type: s.shot.type, clip: !!s.clip, fallback: !!s.fallback, vo: !!s.vo })) } }, async (st) => {
    const dir = path.join(workDir, "edit");
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const bg = safeHex(plan.type_style?.bg, "#111111").replace("#", "0x");
    const segs: string[] = [];
    const starts: number[] = [];
    let t = 0;
    const venc = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-r", String(FPS), "-c:a", "aac", "-ar", "48000", "-ac", "2", "-b:a", "192k"];

    for (const [i, sa] of a.shots.entries()) {
      const d = sa.shot.duration_s;
      const out = `seg${i}.mp4`;
      starts.push(t);
      t += d;
      const fit = `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=${FPS}`;
      if (sa.shot.type === "type" || (!sa.clip && !sa.keyframe)) {
        ff(["-f", "lavfi", "-i", `color=c=${bg}:s=${W}x${H}:d=${d}:r=${FPS}`, "-f", "lavfi", "-t", String(d), "-i", "anullsrc=r=48000:cl=stereo", ...venc, "-t", String(d), out], dir);
      } else if (sa.clip && !sa.fallback) {
        const keepAudio = sa.shot.type === "talking" && sa.clip.hasAudio;
        const vf = `[0:v]${fit},tpad=stop_mode=clone:stop_duration=${d},trim=0:${d},setpts=PTS-STARTPTS[v]`;
        const af = keepAudio ? `;[0:a]aresample=48000,apad,atrim=0:${d},asetpts=PTS-STARTPTS[a]` : "";
        ff(["-i", sa.clip.local, "-f", "lavfi", "-t", String(d), "-i", "anullsrc=r=48000:cl=stereo", "-filter_complex", vf + af, "-map", "[v]", "-map", keepAudio ? "[a]" : "1:a", ...venc, "-t", String(d), out], dir);
      } else {
        // Fallback: slow push-in on the keyframe so a failed clip never kills the run.
        const frames = Math.round(d * FPS);
        const vf = `scale=${W * 1.2}:${H * 1.2}:force_original_aspect_ratio=increase,crop=${W * 1.2}:${H * 1.2},zoompan=z='min(zoom+0.0009,1.15)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${W}x${H}:fps=${FPS},setsar=1`;
        ff(["-loop", "1", "-i", sa.keyframe!.local, "-f", "lavfi", "-t", String(d), "-i", "anullsrc=r=48000:cl=stereo", "-vf", vf, "-map", "0:v", "-map", "1:a", ...venc, "-t", String(d), out], dir);
      }
      segs.push(out);
    }
    // End card.
    ff(["-f", "lavfi", "-i", `color=c=${bg}:s=${W}x${H}:d=${END_S}:r=${FPS}`, "-f", "lavfi", "-t", String(END_S), "-i", "anullsrc=r=48000:cl=stereo", ...venc, "-t", String(END_S), "end.mp4"], dir);
    segs.push("end.mp4");
    const total = t + END_S;

    fs.writeFileSync(path.join(dir, "list.txt"), segs.map((s) => `file '${s}'`).join("\n"));
    ff(["-f", "concat", "-safe", "0", "-i", "list.txt", "-c", "copy", "joined.mp4"], dir);
    fs.writeFileSync(path.join(dir, "subs.ass"), buildAss(plan, a, starts, total, r));

    // Audio: on-camera speech + voiceover form the speech bus; music ducks under it.
    const inputs = ["-i", "joined.mp4"];
    const vos = a.shots.map((sa, i) => ({ sa, i })).filter((x) => !!x.sa.vo);
    vos.forEach((x) => inputs.push("-i", x.sa.vo!.local));
    const musicIdx = a.music ? vos.length + 1 : -1;
    if (a.music) inputs.push("-i", a.music.local);
    const parts: string[] = [`[0:a]aresample=48000[dlg]`];
    vos.forEach((x, k) => parts.push(`[${k + 1}:a]aresample=48000,adelay=${Math.round((starts[x.i] + 0.15) * 1000)}:all=1,volume=1.15[vo${k}]`));
    const speechIns = ["[dlg]", ...vos.map((_, k) => `[vo${k}]`)];
    parts.push(`${speechIns.join("")}amix=inputs=${speechIns.length}:normalize=0:duration=first[speech]`);
    let final = "[speech]";
    if (a.music) {
      const vol = Math.min(0.6, Math.max(0.12, plan.music?.volume ?? 0.25));
      const hasSpeech = a.shots.some((s) => s.vo || (s.shot.type === "talking" && s.clip?.hasAudio));
      parts.push(`[speech]asplit=2[sp1][sp2]`);
      parts.push(`[${musicIdx}:a]aresample=48000,atrim=0:${total},afade=t=out:st=${Math.max(0, total - 1.2)}:d=1.2,volume=${hasSpeech ? vol : 0.9}[mus]`);
      parts.push(`[mus][sp2]sidechaincompress=threshold=0.02:ratio=10:attack=15:release=350[duck]`);
      parts.push(`[sp1][duck]amix=inputs=2:normalize=0:duration=first[mix]`);
      final = "[mix]";
    }
    parts.push(`${final}loudnorm=I=-14:TP=-1.5:LRA=11[aout]`);
    parts.push(`[0:v]ass=subs.ass:fontsdir=${FONTS_DIR}[vout]`);
    ff([...inputs, "-filter_complex", parts.join(";"), "-map", "[vout]", "-map", "[aout]", "-c:v", "libx264", "-preset", "medium", "-crf", "19", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", "-t", String(total), path.resolve(outFile)], dir);
    note(`rendered ${path.basename(outFile)}: ${total.toFixed(1)}s, ${segs.length} segments`);
    st.outputs = { file: outFile, duration_s: total, segments: segs.length };
    return outFile;
  });
}

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { Trace, note } from "../lib/trace.ts";
import { falRun, download, mediaUrl, upload } from "../lib/fal.ts";
import { chatJSON } from "../lib/llm.ts";
import { FAL, MODELS, BUDGET } from "../config.ts";
import type { Research } from "./research.ts";
import type { Plan, Shot } from "./plan.ts";
import { lookFrame } from "./look.ts";
import { renderTaste } from "../taste.ts";

export type ShotAssets = {
  shot: Shot;
  keyframe?: { url: string; local: string };
  clip?: { url: string; local: string; hasAudio: boolean };
  fallback?: boolean; // clip failed: assemble will animate the keyframe instead
  realPhoto?: boolean; // keyframe is the brand's own product photo
  plate?: { url: string; local: string }; // background scene for a product cutout
  vo?: { local: string; duration: number };
};

export type Assets = { shots: ShotAssets[]; music?: { local: string } };

const NO_TEXT = "No text, no captions, no signage, no watermarks, no logos or brand marks on anything (microphones, clothes, cups, devices) anywhere in frame.";

export function probeDuration(file: string): number {
  return Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]).toString().trim()) || 0;
}

function hasAudio(file: string): boolean {
  return execFileSync("ffprobe", ["-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", file]).toString().trim().length > 0;
}

async function genImage(prompt: string, refs: string[], seed: number): Promise<string> {
  if (refs.length) {
    const d = await falRun(FAL.editImage, { prompt, image_urls: refs, aspect_ratio: "9:16", resolution: "1K", output_format: "jpeg", seed }, { timeoutMs: 180_000 });
    return mediaUrl(d);
  }
  const d = await falRun(FAL.textToImage, { prompt, image_size: { width: 1440, height: 2560 }, output_format: "jpeg", num_images: 1 }, { timeoutMs: 180_000 });
  return mediaUrl(d);
}

/** Give the system options: N candidates, a vision judge picks one or rejects them all. */
async function pickImage(shot: Shot, urls: string[], purpose: string, r: Research): Promise<{ choice: number; ok: boolean; issue: string }> {
  return chatJSON({
    model: MODELS.fast,
    user: `These are ${urls.length} candidate keyframes (in order, index 0..${urls.length - 1}) for shot ${shot.id} of a vertical ad for ${r.brand}.
Shot intent: ${purpose}
${r.product_appearance ? `The real product looks like: ${r.product_appearance}` : ""}
${renderTaste(r.taste)}
Pick the strongest frame for a scroll-stopping, believable ad, judged by the taste card and the craft rules. Reject frames with AI tells: warped hands or faces, extra fingers, plastic skin, gibberish text, fake logos, a product that doesn't match the real one, stock-photo blandness.
Return JSON: {"choice": index, "ok": true if the chosen frame is good enough to animate, "issue": "what is wrong, if anything, as a correction for the image prompt"}`,
    images: urls,
    temperature: 0.2,
    maxTokens: 1500,
    label: `pick:${shot.id}`,
  });
}

async function keyframe(
  shot: Shot,
  plan: Plan,
  r: Research,
  dir: string,
  castRefs: Map<string, Promise<string | null>>,
): Promise<{ url: string; local: string }> {
  // Reference images, each with a stated role, so the edit model knows what to copy from which.
  const refs: { url: string; role: string }[] = [];
  let prompt = `${shot.keyframe_prompt}. ${plan.look}. Vertical 9:16 frame.`;
  if (shot.type === "talking" || shot.type === "reaction") {
    const person = plan.cast.find((c) => c.name === shot.speaker) ?? plan.cast[0];
    if (person) prompt = `${person.description}. ${prompt} Natural skin texture, real lived-in setting, phone front-camera framing.`;
    const ref = person ? await castRefs.get(person.name) : null;
    if (ref) refs.push({ url: ref, role: "the person: keep the exact same face, hair and wardrobe" });
  }
  if ((shot.type === "product" || shot.uses_product_photo) && shot.product_image_index != null && r.images[shot.product_image_index]) {
    refs.push({ url: r.images[shot.product_image_index].url, role: "the real product: reproduce it exactly, unchanged in shape, colour and markings" });
    prompt = `${prompt} Product: ${r.product_appearance}`;
  } else if (shot.type === "product") {
    prompt = `${prompt} Product: ${r.product_appearance}`;
  }
  // Inserts in another medium (stop-motion, graphic set) must not be pulled toward the photoreal look frame.
  const otherMedium = /stop-motion|claymation|\bclay\b|felt|papercraft|paper cut|miniature set|graphic set|colour-block|color-block/i.test(shot.keyframe_prompt);
  if (otherMedium) prompt = prompt.replace(`. ${plan.look}.`, ".");
  if (plan.look_frame_url && !otherMedium) refs.push({ url: plan.look_frame_url, role: "STYLE ONLY: match its colour grade, lighting, lens and film texture; do not copy its content or composition" });
  if (refs.length) prompt = `Reference images, in order: ${refs.map((x, i) => `(${i + 1}) ${x.role}`).join("; ")}. ${prompt}`;
  prompt += ` ${NO_TEXT}`;

  let issue = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const p = issue ? `${prompt} Correction: ${issue}` : prompt;
    const opts = await Promise.allSettled(Array.from({ length: BUDGET.keyframeOptions }, (_, i) => genImage(p, refs.map((x) => x.url), 1000 * attempt + i + Math.floor(Math.random() * 1e6))));
    const urls = opts.flatMap((o) => (o.status === "fulfilled" ? [o.value] : []));
    if (!urls.length) continue;
    let pick = { choice: 0, ok: true, issue: "" };
    try {
      pick = await pickImage(shot, urls, `${shot.type}: ${shot.keyframe_prompt}`, r);
    } catch (e: any) {
      note(`pick failed for ${shot.id}: ${e.message}`);
    }
    const url = urls[Math.min(Math.max(0, pick.choice), urls.length - 1)];
    note(`${shot.id} keyframe: picked ${pick.choice + 1}/${urls.length}, ok=${pick.ok}${pick.issue ? `, issue: ${pick.issue}` : ""}`);
    if (pick.ok || attempt === 1) {
      const local = await download(url, path.join(dir, `${shot.id}-key.jpg`));
      return { url, local };
    }
    issue = pick.issue;
  }
  throw new Error(`no keyframe for ${shot.id}`);
}

async function animate(shot: Shot, plan: Plan, key: { url: string }, dir: string, extra = ""): Promise<{ url: string; local: string; hasAudio: boolean }> {
  let d: any;
  if (shot.type === "reaction") {
    const prompt = `${shot.motion_prompt}. Silent reaction filmed on a phone front camera: the person does not speak, mouth closed or only a small breath. Natural micro-expressions, slight handheld wobble, real room tone. No text on screen, no music. ${extra}`;
    d = await falRun(FAL.talking, { prompt, image_url: key.url, aspect_ratio: "9:16", duration: shot.duration_s <= 4 ? "4s" : shot.duration_s <= 6 ? "6s" : "8s", generate_audio: false, resolution: "720p" }, { timeoutMs: 360_000, retries: 1 });
  } else if (shot.type === "talking" && process.env.TALKING_ENGINE !== "veo") {
    // Voice first (ElevenLabs, natural delivery), then lip-sync the keyframe to it (HeyGen Avatar 6).
    const person = plan.cast.find((c) => c.name === shot.speaker) ?? plan.cast[0];
    const tts = await falRun(FAL.tts, { text: shot.dialogue, voice: person?.voice ?? plan.narrator_voice, stability: 0.4 }, { timeoutMs: 120_000 });
    const audioUrl = mediaUrl(tts);
    const audioLocal = await download(audioUrl, path.join(dir, `${shot.id}-line.mp3`));
    const spoken = probeDuration(audioLocal);
    shot.duration_s = Math.max(2, Math.min(10, Math.round((spoken + 0.35) * 10) / 10)); // the line sets the shot length
    d = await falRun(
      FAL.avatar,
      { image_url: key.url, audio_url: audioUrl, motion_prompt: `${shot.motion_prompt}. Talking casually into a handheld phone camera like telling a friend: natural head movement, blinks, small hand gestures, genuine expressions. ${extra}`.slice(0, 1150), resolution: "1080p" },
      { timeoutMs: 300_000, retries: 1 },
    );
  } else if (shot.type === "talking") {
    const person = plan.cast.find((c) => c.name === shot.speaker) ?? plan.cast[0];
    const prompt = `${shot.motion_prompt}. The person (${person?.description ?? "on camera"}) talks straight into their phone camera, casually, like telling a friend, with natural pauses, small head movements, hand gestures and real expressions: "${shot.dialogue}". Lips match every syllable exactly; speaks at a relaxed natural pace and finishes the line before the clip ends. Selfie-style handheld phone footage held at arm's length, subtle natural sway, real ambient sound of the location. Hands relaxed with five fingers, mostly out of frame. Every object is plain and unbranded: no logos, no text, no brand marks on microphones, clothes, cups or signs. No subtitles, no on-screen text, no background music. ${extra}`;
    d = await falRun(FAL.talking, { prompt, image_url: key.url, aspect_ratio: "9:16", duration: `${shot.duration_s}s`, generate_audio: true, resolution: "720p" }, { timeoutMs: 360_000, retries: 1 });
  } else {
    const prompt = `${shot.motion_prompt}. ${plan.look}. Smooth, physically plausible motion. Hands, if any, are anatomically correct. Every object is plain and unbranded: no logos, no text, no brand marks anywhere. ${extra}`;
    const input = FAL.broll.includes("veo")
      ? { image_url: key.url, prompt: `${prompt} No dialogue.`, aspect_ratio: "9:16", duration: shot.duration_s <= 4 ? "4s" : shot.duration_s <= 6 ? "6s" : "8s", generate_audio: false, resolution: "720p" }
      : { start_image_url: key.url, prompt, duration: Math.max(3, Math.ceil(shot.duration_s)), resolution: "720p" };
    d = await falRun(FAL.broll, input, { timeoutMs: 360_000, retries: 1 });
  }
  const url = mediaUrl(d);
  const local = await download(url, path.join(dir, `${shot.id}-clip.mp4`));
  return { url, local, hasAudio: hasAudio(local) };
}

/** Check a finished clip by looking at three frames of it. */
async function checkClip(shot: Shot, clipFile: string, dir: string): Promise<{ ok: boolean; issue: string }> {
  const dur = probeDuration(clipFile);
  const frames: string[] = [];
  for (const [i, t] of [0.2, 0.5, 0.85].entries()) {
    const f = path.join(dir, `${shot.id}-qc-${i}.jpg`);
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-ss", String(dur * t), "-i", clipFile, "-frames:v", "1", "-vf", "scale=540:-2", f]);
    frames.push(await upload(f));
  }
  return chatJSON({
    model: MODELS.fast,
    user: `Three frames (early, middle, late) from a generated clip for shot ${shot.id} (${shot.type}): ${shot.motion_prompt}.
Does it hold up as a real ad shot? Fail it for: melting or morphing objects/faces, extra limbs or fingers, garbled text or fake logos, the product changing shape, nightmare artifacts. Mild softness is fine.
Return JSON: {"ok": true/false, "issue": "short description of the problem, phrased as a fix for the video prompt"}`,
    images: frames,
    temperature: 0.1,
    maxTokens: 1500,
    label: `qc:${shot.id}`,
  });
}

async function voiceover(shot: Shot, plan: Plan, dir: string): Promise<{ local: string; duration: number } | undefined> {
  if (!shot.vo?.trim()) return;
  const tags = (plan.vo_style.match(/\[[^\]]+\]/g) ?? []).slice(0, 2).join(" ");
  const d = await falRun(FAL.tts, { text: `${tags} ${shot.vo}`.trim(), voice: plan.narrator_voice, stability: 0.5 }, { timeoutMs: 120_000 });
  const local = await download(mediaUrl(d), path.join(dir, `${shot.id}-vo.mp3`));
  return { local, duration: probeDuration(local) };
}

export async function generateShot(sa: ShotAssets, plan: Plan, r: Research, dir: string, castRefs: Map<string, Promise<string | null>>, trace: Trace, deadline: number, fix = "") {
  const shot = sa.shot;
  if (shot.type === "type") return sa;
  if (shot.type === "product") {
    // Product beats are animated in code from a still (the real photo when we have one): instant, exact product.
    await trace.step(`shot-${shot.id}-product-still`, { phase: "generate", model: null, inputs: { shot } }, async (s) => {
      const photo = shot.uses_product_photo && shot.product_image_index != null ? r.images[shot.product_image_index] : undefined;
      if (photo) {
        sa.keyframe = { url: photo.url, local: photo.local };
        sa.realPhoto = true;
        if (shot.scene_prompt?.trim()) {
          // Generate only the empty scene; the real product is composited in code, so it can't come out wrong.
          sa.plate = await keyframe(
            { ...shot, id: `${shot.id}-plate`, type: "broll", uses_product_photo: false, keyframe_prompt: `${shot.scene_prompt}. Empty space in the centre of the frame where an object will be placed. No products, no devices, no packaging, no text.` },
            plan, r, dir, castRefs,
          ).catch(() => undefined);
        }
      } else if (r.site_screenshots?.[0]) {
        // No product photo: show the brand's real website (a screen), never a generated product.
        sa.keyframe = { url: "", local: r.site_screenshots[0] };
        sa.realPhoto = true;
        note(`${shot.id}: no product photo, using the real site screenshot`);
      } else {
        throw new Error(`${shot.id}: product shot without a real image (plan sanitizer should have made it a type card)`);
      }
      const src = photo ? r.images.indexOf(photo) : -1;
      s.outputs = { keyframe: sa.keyframe.url || sa.keyframe.local, research_image_index: src, research_image: photo?.description, plate: sa.plate?.url, real_photo: !!sa.realPhoto, motion: shot.motion ?? "push-in" };
    });
    return sa;
  }
  await trace.step(`shot-${shot.id}-${shot.type}${fix ? "-redo" : ""}`, { phase: "generate", model: shot.type === "talking" || shot.type === "reaction" ? FAL.talking : FAL.broll, inputs: { shot, fix } }, async (s) => {
    if (shot.type === "talking" || shot.type === "reaction") {
      const person = plan.cast.find((c) => c.name === shot.speaker) ?? plan.cast[0];
      if (person) await castRefs.get(person.name); // the cast portrait may double as this shot's keyframe
    }
    if (!sa.keyframe || fix) sa.keyframe = await keyframe(fix ? { ...shot, keyframe_prompt: `${shot.keyframe_prompt}. ${fix}` } : shot, plan, r, dir, castRefs);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const clip = await animate(shot, plan, sa.keyframe, dir, fix);
        const qc = Date.now() < deadline - 6 * 60_000 ? await checkClip(shot, clip.local, dir).catch(() => ({ ok: true, issue: "" })) : { ok: true, issue: "skipped: low on time" };
        note(`${shot.id} clip qc ok=${qc.ok} ${qc.issue}`);
        sa.clip = clip;
        sa.fallback = false;
        if (qc.ok || attempt === 1 || Date.now() > deadline - 7 * 60_000) break;
        fix = `${fix} ${qc.issue}`.trim();
      } catch (e: any) {
        note(`${shot.id} animate failed: ${e.message}`);
      }
    }
    if (!sa.clip) {
      sa.fallback = true;
      note(`${shot.id}: falling back to an animated still`);
    }
    s.outputs = { keyframe: sa.keyframe?.url, clip: sa.clip?.url, fallback: !!sa.fallback };
  });
  return sa;
}

export async function generate(
  plan: Plan, r: Research, trace: Trace, workDir: string, deadline: number,
  early?: { lookId: string; look: Promise<import("./look.ts").LookFrame | null> },
): Promise<{ assets: Assets; castRefs: Map<string, Promise<string | null>> }> {
  const dir = path.join(workDir, "assets");
  fs.mkdirSync(dir, { recursive: true });
  const shots: ShotAssets[] = plan.shots.map((shot) => ({ shot }));

  // Images first: lock the film's look before generating any shot.
  // Reuse the look frame started during plan judging, unless the revision switched to a different look.
  const look = early && early.lookId === plan.look_id ? await early.look : await lookFrame(plan, r, trace, dir);
  if (look) plan.look_frame_url = look.url;

  // One reference portrait per speaking cast member, so the same face appears in every talking shot.
  const castRefs = new Map<string, Promise<string | null>>();
  for (const person of plan.cast ?? []) {
    const onCam = (s: Shot) => (s.type === "talking" || s.type === "reaction") && (s.speaker === person.name || plan.cast.length === 1);
    if (!plan.shots.some(onCam)) continue;
    castRefs.set(
      person.name,
      trace
        .step(`cast-${person.name}`, { phase: "generate", model: FAL.textToImage, inputs: person }, async (s) => {
          const idx = plan.shots.findIndex(onCam);
          const k = await keyframe(plan.shots[idx], { ...plan, cast: [person] }, r, dir, new Map());
          shots[idx].keyframe = k; // the first talking shot uses the portrait directly
          s.outputs = { portrait: k.url, used_for: plan.shots[idx].id };
          return k.url;
        })
        .catch(() => null),
    );
  }

  const audio = trace.step("audio", { phase: "generate", model: `${FAL.tts} + ${FAL.music}` }, async (s) => {
    const total = plan.shots.reduce((a, x) => a + x.duration_s, 0) + 2.5;
    const [vos, music] = await Promise.all([
      Promise.all(shots.map(async (sa) => (sa.vo = await voiceover(sa.shot, plan, dir).catch((e) => (note(`vo ${sa.shot.id} failed: ${e.message}`), undefined))))),
      plan.music
        ? falRun(FAL.music, { prompt: `${plan.music.prompt}. Should sound like a trending TikTok/Reels audio a creator picked, slightly lo-fi and raw, a clear hook from the first second, no corporate build-ups, no stock-ad polish, no vocals.`, music_length_ms: Math.round(total * 1000) + 5000, force_instrumental: true }, { timeoutMs: 240_000 })
            .then((d) => download(mediaUrl(d), path.join(dir, "music.mp3")))
            .catch((e) => (note(`music failed: ${e.message}`), undefined))
        : Promise.resolve(undefined),
    ]);
    s.outputs = { vo: vos.filter(Boolean).length, music: !!music };
    return music;
  });

  await Promise.all(shots.map((sa) => generateShot(sa, plan, r, dir, castRefs, trace, deadline)));
  const music = await audio;
  return { assets: { shots, music: music ? { local: music } : undefined }, castRefs };
}

import React from "react";
import {
  AbsoluteFill,
  Freeze,
  Img,
  OffthreadVideo,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import type { RenderShot } from "../phases/render-remotion.ts";
import { beatPulse, displayFont, readableOn, withAlpha } from "./util.ts";
import type { Brand } from "./util.ts";

type ShotProps = { shot: RenderShot; brand: Brand; beats: number[] };

/** Ken Burns transform for a still image, per motion, over the shot's progress. */
function kenBurns(motion: RenderShot["motion"], p: number, dropSpring: number): string {
  switch (motion) {
    case "pull-out":
      return `scale(${interpolate(p, [0, 1], [1.18, 1.02])})`;
    case "pan-left":
      return `scale(1.16) translateX(${interpolate(p, [0, 1], [5, -5])}%)`;
    case "pan-right":
      return `scale(1.16) translateX(${interpolate(p, [0, 1], [-5, 5])}%)`;
    case "parallax":
      return `scale(${interpolate(p, [0, 1], [1.1, 1.2])}) translate(${interpolate(p, [0, 1], [-2, 2])}%, ${interpolate(p, [0, 1], [2, -2])}%)`;
    case "drop":
      return `scale(${interpolate(dropSpring, [0, 1], [1.35, 1.04])}) translateY(${interpolate(dropSpring, [0, 1], [-6, 0])}%)`;
    case "push-in":
    default:
      return `scale(${interpolate(p, [0, 1], [1.02, 1.18])})`;
  }
}

function useShotClock(shot: RenderShot) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const total = Math.max(1, Math.round(shot.duration * fps));
  const p = Math.min(1, Math.max(0, frame / total));
  const tAbs = shot.start + frame / fps;
  return { frame, fps, total, p, tAbs };
}

export const VideoShot: React.FC<ShotProps> = ({ shot }) => {
  const { frame, fps, p } = useShotClock(shot);
  if (!shot.src) return null;
  const clipFrames = shot.clipDurationSec ? Math.floor(shot.clipDurationSec * fps) : Infinity;
  const freezeAt = Math.max(0, clipFrames - 2);
  const video = (
    <OffthreadVideo
      src={staticFile(shot.src)}
      muted
      style={{ width: "100%", height: "100%", objectFit: "cover" }}
    />
  );
  return (
    <AbsoluteFill style={{ backgroundColor: "#000", overflow: "hidden" }}>
      <AbsoluteFill
        style={{
          // Talking clips get hard punch-in "jump cuts" every ~1.4s (alternating framing), the way creators edit.
          transform: shot.punchIn
            ? `scale(${Math.floor(frame / Math.round(1.4 * fps)) % 2 === 1 ? 1.16 : 1.0}) translateY(${Math.floor(frame / Math.round(1.4 * fps)) % 2 === 1 ? -40 : 0}px)`
            : `scale(${interpolate(p, [0, 1], [1.0, 1.05])})`,
        }}
      >
        {frame >= freezeAt ? <Freeze frame={freezeAt}>{video}</Freeze> : video}
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

export const StillShot: React.FC<ShotProps> = ({ shot, beats }) => {
  const { frame, fps, p, tAbs } = useShotClock(shot);
  if (!shot.src) return null;
  const drop = spring({ frame, fps, config: { damping: 14, stiffness: 120 } });
  const bump = shot.kind === "product" ? 1 + 0.035 * beatPulse(tAbs, beats) : 1;
  return (
    <AbsoluteFill style={{ backgroundColor: "#000", overflow: "hidden" }}>
      <AbsoluteFill style={{ transform: `${kenBurns(shot.motion, p, drop)} scale(${bump})` }}>
        <Img src={staticFile(shot.src)} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

export const ProductShot: React.FC<ShotProps> = (props) => {
  const { shot, brand, beats } = props;
  const { frame, fps, p, tAbs } = useShotClock(shot);
  if (shot.screen && shot.src) {
    // Software product: the real UI, large and sharp, like a screen recording pushed in on a desk of brand colour.
    const enter = spring({ frame, fps, config: { damping: 15, stiffness: 120 } });
    const zoom = interpolate(p, [0, 1], [1, 1.12]);
    return (
      <AbsoluteFill style={{ backgroundColor: brand.bg, alignItems: "center", justifyContent: "center", overflow: "hidden" }}>
        <AbsoluteFill style={{ background: `radial-gradient(circle at 50% 45%, ${withAlpha(brand.accent, 0.3)} 0%, transparent 60%)` }} />
        <Img
          src={staticFile(shot.src)}
          style={{
            width: 960,
            maxHeight: 1300,
            objectFit: "contain",
            borderRadius: 26,
            boxShadow: "0 40px 90px rgba(0,0,0,0.45), 0 0 0 1px rgba(255,255,255,0.08)",
            transform: `translateY(${interpolate(enter, [0, 1], [80, -40])}px) scale(${interpolate(enter, [0, 1], [0.92, 1]) * zoom})`,
            opacity: interpolate(enter, [0, 0.4], [0, 1], { extrapolateRight: "clamp" }),
          }}
        />
      </AbsoluteFill>
    );
  }
  if (!shot.cutout) return <StillShot {...props} />;
  const t = frame / fps;
  const pulse = beatPulse(tAbs, beats);
  const enter = spring({ frame, fps, config: { damping: 13, stiffness: 110, mass: 0.9 } });
  const isDrop = shot.motion === "drop";
  const enterY = isDrop ? interpolate(enter, [0, 1], [-1300, 0]) : interpolate(enter, [0, 1], [120, 0]);
  const enterScale = isDrop ? 1 : interpolate(enter, [0, 1], [0.86, 1]);
  // On a real scene plate the product must sit on a surface, not hover: no float, no wobble.
  const floatY = shot.plate ? 0 : Math.sin(t * 2.2) * 16;
  const rot = shot.plate ? 0 : Math.sin(t * 1.4) * 2.2;
  const zoom =
    shot.motion === "pull-out" ? interpolate(p, [0, 1], [1.1, 0.98]) : interpolate(p, [0, 1], [0.98, 1.08]);
  const panX = shot.motion === "pan-left" ? interpolate(p, [0, 1], [40, -40]) : shot.motion === "pan-right" ? interpolate(p, [0, 1], [-40, 40]) : 0;
  // Background parallax moves the opposite way, slower.
  const bgShift = -panX * 0.4 + Math.sin(t * 0.8) * 20;
  const scale = enterScale * zoom * (1 + 0.045 * pulse);
  const shadowScale = interpolate(floatY, [-16, 16], [0.9, 1.05]);
  return (
    <AbsoluteFill style={{ backgroundColor: brand.bg, overflow: "hidden" }}>
      {shot.plate ? (
        // Generated scene plate (no product in it); the REAL product cutout is composited on top.
        <AbsoluteFill style={{ transform: `scale(${1.08 + 0.04 * p}) translateX(${bgShift * 0.6}px)` }}>
          <Img src={staticFile(shot.plate)} style={{ width: "100%", height: "100%", objectFit: "cover", filter: "blur(2px) brightness(0.9)" }} />
        </AbsoluteFill>
      ) : shot.src ? (
        <AbsoluteFill style={{ opacity: 0.35, transform: `scale(1.25) translateX(${bgShift}px)` }}>
          <Img src={staticFile(shot.src)} style={{ width: "100%", height: "100%", objectFit: "cover", filter: "blur(30px)" }} />
        </AbsoluteFill>
      ) : null}
      <AbsoluteFill
        style={{
          background: shot.plate
            ? `radial-gradient(circle at 50% 50%, transparent 40%, rgba(0,0,0,0.35) 100%)`
            : `radial-gradient(circle at 50% ${44 + bgShift * 0.02}%, ${withAlpha(brand.accent, 0.38 + 0.15 * pulse)} 0%, ${withAlpha(brand.accent, 0.08)} 38%, transparent 62%)`,
        }}
      />
      {/* floor shadow */}
      <div
        style={{
          position: "absolute",
          left: "50%",
          top: "69%",
          width: 620,
          height: 90,
          marginLeft: -310,
          borderRadius: "50%",
          background: "radial-gradient(ellipse at center, rgba(0,0,0,0.45) 0%, rgba(0,0,0,0) 70%)",
          transform: `translateX(${panX}px) scale(${shadowScale * enter})`,
          filter: "blur(6px)",
        }}
      />
      <AbsoluteFill style={{ alignItems: "center", justifyContent: shot.plate ? "flex-end" : "center", paddingTop: 80, paddingBottom: shot.plate ? 330 : 0 }}>
        <Img
          src={staticFile(shot.cutout)}
          style={{
            width: 780,
            height: 780,
            objectFit: "contain",
            transform: `translate(${panX}px, ${enterY + floatY}px) rotate(${rot}deg) scale(${scale})`,
            filter: "drop-shadow(0 40px 50px rgba(0,0,0,0.45)) drop-shadow(0 8px 14px rgba(0,0,0,0.3))",
          }}
        />
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

type Token = { text: string; hl: boolean };

function parseTypeText(text: string): Token[] {
  const raw = text.trim().split(/\s+/).filter(Boolean);
  let anyMarked = false;
  const toks = raw.map((w) => {
    const m = /^\*(.+)\*([.,!?]*)$/.exec(w);
    if (m) {
      anyMarked = true;
      return { text: m[1] + m[2], hl: true };
    }
    return { text: w.replace(/\*/g, ""), hl: false };
  });
  if (!anyMarked && toks.length > 1) {
    // Highlight the longest word in the back half, which is usually the payoff.
    let best = Math.floor(toks.length / 2);
    for (let i = Math.floor(toks.length / 2); i < toks.length; i++) {
      if (toks[i].text.length >= toks[best].text.length) best = i;
    }
    toks[best].hl = true;
  }
  return toks;
}

export const TypeCard: React.FC<ShotProps> = ({ shot, brand, beats }) => {
  const { frame, fps, p, tAbs } = useShotClock(shot);
  const tokens = parseTypeText(shot.text ?? "");
  const chars = tokens.reduce((n, t) => n + t.text.length + 1, 0);
  const longest = tokens.reduce((n, t) => Math.max(n, t.text.length), 1);
  // Fit: longest word must fit the width; total block must fit ~800px of height.
  const fontSize = Math.round(Math.min(190, 900 / (longest * 0.9), Math.sqrt((900 * 760) / (Math.max(chars, 1) * 0.78 * 1.12))));
  const pulse = beatPulse(tAbs, beats);
  const stagger = Math.max(2, Math.min(5, Math.floor((shot.duration * fps * 0.45) / Math.max(1, tokens.length))));
  const hlText = readableOn(brand.accent);
  const font = displayFont(brand);
  return (
    <AbsoluteFill style={{ backgroundColor: brand.bg, overflow: "hidden" }}>
      <AbsoluteFill
        style={{
          background: `radial-gradient(circle at 50% 38%, ${withAlpha(brand.accent, 0.12 + 0.12 * pulse)} 0%, transparent 60%)`,
        }}
      />
      <div
        style={{
          position: "absolute",
          left: 80,
          right: 80,
          top: 330,
          height: 780,
          display: "flex",
          flexWrap: "wrap",
          alignContent: "center",
          justifyContent: "center",
          columnGap: fontSize * 0.28,
          rowGap: fontSize * 0.1,
          transform: `scale(${(1 + 0.04 * pulse) * interpolate(p, [0, 1], [1, 1.04])})`,
        }}
      >
        {tokens.map((tok, i) => {
          const s = spring({ frame: frame - i * stagger, fps, config: { damping: 12, stiffness: 170, mass: 0.7 } });
          const hlS = spring({ frame: frame - i * stagger - 4, fps, config: { damping: 16, stiffness: 140 } });
          return (
            <span
              key={i}
              style={{
                position: "relative",
                display: "inline-block",
                fontFamily: font,
                fontWeight: 900,
                fontSize,
                lineHeight: 1.08,
                textTransform: "uppercase",
                letterSpacing: "-0.01em",
                color: tok.hl ? hlText : brand.fg,
                opacity: interpolate(s, [0, 0.4], [0, 1], { extrapolateRight: "clamp" }),
                transform: `translateY(${interpolate(s, [0, 1], [fontSize * 0.6, 0])}px) scale(${interpolate(s, [0, 1], [0.7, 1])})`,
                padding: tok.hl ? `0 ${fontSize * 0.12}px` : 0,
              }}
            >
              {tok.hl ? (
                <span
                  style={{
                    position: "absolute",
                    left: 0,
                    right: 0,
                    top: "8%",
                    bottom: "4%",
                    background: brand.accent,
                    transformOrigin: "left center",
                    transform: `scaleX(${hlS}) rotate(-1.5deg)`,
                    zIndex: 0,
                  }}
                />
              ) : null}
              <span style={{ position: "relative", zIndex: 1, color: tok.hl && hlS < 0.35 ? brand.fg : undefined }}>
                {tok.text}
              </span>
            </span>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};

export const OverlayLabel: React.FC<{ text: string; brand: Brand }> = ({ text, brand }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const s = spring({ frame: frame - 3, fps, config: { damping: 13, stiffness: 160 } });
  const n = text.length;
  const fontSize = n < 24 ? 84 : n < 45 ? 70 : n < 70 ? 60 : 52; // wrap to 2-3 lines rather than shrink
  return (
    <AbsoluteFill style={{ alignItems: "center", justifyContent: "flex-start", top: 300 }}>
      <div
        style={{
          maxWidth: 960,
          background: brand.accent,
          color: readableOn(brand.accent),
          fontFamily: displayFont(brand),
          fontWeight: 900,
          fontSize,
          lineHeight: 1.1,
          textTransform: "uppercase",
          textAlign: "center",
          padding: "18px 34px",
          borderRadius: 14,
          boxShadow: "0 18px 40px rgba(0,0,0,0.35)",
          opacity: interpolate(s, [0, 0.3], [0, 1], { extrapolateRight: "clamp" }),
          transform: `translateY(${interpolate(s, [0, 1], [-40, 0])}px) scale(${interpolate(s, [0, 1], [0.8, 1])}) rotate(-1.5deg)`,
        }}
      >
        {text}
      </div>
    </AbsoluteFill>
  );
};

/**
 * TikTok-native text hook (silent UGC): plain white text with a thin dark outline, in the creator's own
 * casing, sitting in the upper third from the very first frame. No entrance animation: it is "already there".
 */
export const HookText: React.FC<{ text: string }> = ({ text }) => {
  const len = text.length;
  const fontSize = len < 40 ? 74 : len < 70 ? 64 : 56;
  const o = "rgba(0,0,0,0.9)";
  return (
    <AbsoluteFill style={{ alignItems: "center", justifyContent: "flex-start", top: 470 }}>
      <div
        style={{
          maxWidth: 900,
          padding: "0 40px",
          color: "#ffffff",
          fontFamily: '"Helvetica Neue", Helvetica, Arial, sans-serif',
          fontWeight: 700,
          fontSize,
          lineHeight: 1.22,
          textAlign: "center",
          textShadow: `-2px -2px 0 ${o}, 2px -2px 0 ${o}, -2px 2px 0 ${o}, 2px 2px 0 ${o}, 0 3px 10px rgba(0,0,0,0.5)`,
        }}
      >
        {text}
      </div>
    </AbsoluteFill>
  );
};

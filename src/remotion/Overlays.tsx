import React, { useMemo } from "react";
import { AbsoluteFill, interpolate, random, spring, useCurrentFrame, useVideoConfig } from "remotion";
import type { RenderProps } from "../phases/render-remotion.ts";
import { SANS_STACK, SERIF_STACK, beatPulse, displayFont, groupWords, readableOn, withAlpha } from "./util.ts";
import type { Brand } from "./util.ts";

export const Captions: React.FC<{ captions: RenderProps["captions"]; brand: Brand; hideFrom: number }> = ({
  captions,
  brand,
  hideFrom,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const style = captions.style;
  const groups = useMemo(
    () => groupWords(captions.words ?? [], style === "tiktok" ? 3 : style === "doc" ? 7 : 5),
    [captions.words, style],
  );
  if (style === "none" || frame >= hideFrom) return null;
  const t = frame / fps;
  const g = groups.find((x) => t >= x.start && t < x.end);
  if (!g) return null;
  const gFrame = frame - Math.round(g.start * fps);
  const activeIdx = (() => {
    let idx = -1;
    for (let i = 0; i < g.words.length; i++) if (t >= g.words[i].start) idx = i;
    return idx;
  })();

  if (style === "tiktok") {
    const pop = spring({ frame: gFrame, fps, config: { damping: 12, stiffness: 220, mass: 0.6 } });
    const totalChars = g.words.reduce((n, w) => n + w.text.length + 1, 0);
    const fontSize = Math.round(Math.min(112, 1900 / Math.max(totalChars, 8)));
    return (
      <AbsoluteFill style={{ pointerEvents: "none" }}>
        <div
          style={{
            position: "absolute",
            left: 60,
            right: 60,
            top: "62%",
            transform: `translateY(-50%) scale(${interpolate(pop, [0, 1], [0.82, 1])})`,
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "center",
            columnGap: fontSize * 0.36,
            rowGap: 6,
          }}
        >
          {g.words.map((w, i) => {
            const active = i === activeIdx;
            return (
              <span
                key={i}
                style={{
                  fontFamily: displayFont(brand),
                  fontWeight: 900,
                  fontSize,
                  lineHeight: 1.12,
                  textTransform: "uppercase",
                  color: active ? brand.accent : "#ffffff",
                  WebkitTextStroke: `${Math.round(fontSize * 0.16)}px #000`,
                  paintOrder: "stroke fill",
                  textShadow: "0 6px 18px rgba(0,0,0,0.55)",
                  display: "inline-block",
                  transform: `scale(${active ? 1.06 : 1})`,
                  transformOrigin: "center",
                  opacity: i <= activeIdx ? 1 : 0.92,
                }}
              >
                {w.text}
              </span>
            );
          })}
        </div>
      </AbsoluteFill>
    );
  }

  const fade = interpolate(gFrame, [0, 4], [0, 1], { extrapolateRight: "clamp" });
  if (style === "doc") {
    return (
      <AbsoluteFill style={{ pointerEvents: "none" }}>
        <div
          style={{
            position: "absolute",
            left: 90,
            right: 90,
            bottom: 300,
            textAlign: "center",
            fontFamily: SERIF_STACK,
            fontSize: 56,
            lineHeight: 1.3,
            color: "#fff",
            textShadow: "0 2px 4px rgba(0,0,0,0.7), 0 0 28px rgba(0,0,0,0.6)",
            opacity: fade,
          }}
        >
          {g.words.map((w, i) => (
            <span key={i} style={{ opacity: i <= activeIdx ? 1 : 0.5 }}>
              {w.text}
              {i < g.words.length - 1 ? " " : ""}
            </span>
          ))}
        </div>
      </AbsoluteFill>
    );
  }

  // minimal
  return (
    <AbsoluteFill style={{ pointerEvents: "none" }}>
      <div style={{ position: "absolute", left: 0, right: 0, bottom: 340, display: "flex", justifyContent: "center", opacity: fade }}>
        <div
          style={{
            maxWidth: 880,
            textAlign: "center",
            fontFamily: SANS_STACK,
            fontWeight: 600,
            fontSize: 44,
            lineHeight: 1.3,
            color: "#fff",
            background: "rgba(0,0,0,0.45)",
            padding: "12px 26px",
            borderRadius: 12,
          }}
        >
          {g.words.map((w) => w.text).join(" ")}
        </div>
      </div>
    </AbsoluteFill>
  );
};

export const EndCard: React.FC<{ brand: Brand; start: number; beats: number[] }> = ({ brand, start, beats }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const tAbs = start + frame / fps;
  const pulse = beatPulse(tAbs, beats);
  const fadeIn = interpolate(frame, [0, 6], [0, 1], { extrapolateRight: "clamp" });
  const nameS = spring({ frame: frame - 2, fps, config: { damping: 12, stiffness: 120 } });
  const lineS = spring({ frame: frame - 10, fps, config: { damping: 16, stiffness: 120 } });
  const ctaS = spring({ frame: frame - 18, fps, config: { damping: 10, stiffness: 140 } });
  const font = displayFont(brand);
  const nameSize = Math.round(Math.min(210, 940 / (Math.max(brand.name.length, 3) * 0.72)));
  const ctaText = readableOn(brand.accent);
  return (
    <AbsoluteFill style={{ backgroundColor: brand.bg, opacity: fadeIn, alignItems: "center", justifyContent: "center" }}>
      <AbsoluteFill
        style={{ background: `radial-gradient(circle at 50% 40%, ${withAlpha(brand.accent, 0.22)} 0%, transparent 58%)` }}
      />
      <div style={{ position: "absolute", top: 560, left: 70, right: 70, textAlign: "center" }}>
        <div
          style={{
            fontFamily: font,
            fontWeight: 900,
            fontSize: nameSize,
            lineHeight: 1.0,
            color: brand.fg,
            textTransform: "uppercase",
            letterSpacing: "-0.01em",
            transform: `scale(${interpolate(nameS, [0, 1], [1.4, 1])})`,
            opacity: interpolate(nameS, [0, 0.3], [0, 1], { extrapolateRight: "clamp" }),
          }}
        >
          {brand.name}
        </div>
        <div
          style={{
            marginTop: 40,
            fontFamily: SANS_STACK,
            fontWeight: 500,
            fontSize: 54,
            lineHeight: 1.25,
            color: brand.fg,
            opacity: interpolate(lineS, [0, 1], [0, 0.9]),
            transform: `translateY(${interpolate(lineS, [0, 1], [30, 0])}px)`,
          }}
        >
          {brand.line}
        </div>
      </div>
      <div style={{ position: "absolute", top: 1080, left: 0, right: 0, display: "flex", justifyContent: "center" }}>
        <div
          style={{
            fontFamily: font,
            fontWeight: 900,
            fontSize: 62,
            textTransform: "uppercase",
            color: ctaText,
            background: brand.accent,
            padding: "28px 70px",
            borderRadius: 999,
            boxShadow: `0 20px 50px ${withAlpha(brand.accent, 0.45)}`,
            opacity: interpolate(ctaS, [0, 0.3], [0, 1], { extrapolateRight: "clamp" }),
            transform: `scale(${interpolate(ctaS, [0, 1], [0.6, 1]) * (1 + 0.05 * pulse)})`,
          }}
        >
          {brand.cta}
        </div>
      </div>
    </AbsoluteFill>
  );
};

export const Grain: React.FC = () => {
  const frame = useCurrentFrame();
  const seed = Math.floor(random(`grain-${frame % 12}`) * 1000);
  return (
    <AbsoluteFill style={{ pointerEvents: "none" }}>
      <svg width="100%" height="100%" style={{ position: "absolute", inset: 0, opacity: 0.11, mixBlendMode: "overlay" }}>
        <filter id="adgrain">
          <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves={2} seed={seed} stitchTiles="stitch" />
          <feColorMatrix type="saturate" values="0" />
        </filter>
        <rect width="100%" height="100%" filter="url(#adgrain)" />
      </svg>
      <AbsoluteFill
        style={{ background: "radial-gradient(ellipse at 50% 45%, rgba(0,0,0,0) 55%, rgba(0,0,0,0.42) 100%)" }}
      />
    </AbsoluteFill>
  );
};

/** Quick 3-frame white flash, used on cuts that land on a beat. */
export const Flash: React.FC = () => {
  const frame = useCurrentFrame();
  const o = interpolate(frame, [0, 3], [0.55, 0], { extrapolateRight: "clamp" });
  return <AbsoluteFill style={{ backgroundColor: "#fff", opacity: o, pointerEvents: "none" }} />;
};

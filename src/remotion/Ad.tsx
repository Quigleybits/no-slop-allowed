import React, { useEffect, useState } from "react";
import { AbsoluteFill, Sequence, continueRender, delayRender, interpolate, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import type { RenderProps, RenderShot } from "../phases/render-remotion.ts";
import { BRAND_FONT_NAME } from "./util.ts";
import type { Brand } from "./util.ts";
import { HookText, OverlayLabel, ProductShot, StillShot, TypeCard, VideoShot } from "./Shots.tsx";
import { Captions, EndCard, Flash, Grain } from "./Overlays.tsx";

function useBrandFont(fontFile?: string) {
  const [handle] = useState(() => (fontFile ? delayRender(`font ${fontFile}`) : null));
  useEffect(() => {
    if (!fontFile || handle === null) return;
    const face = new FontFace(BRAND_FONT_NAME, `url(${staticFile(fontFile)})`);
    face
      .load()
      .then((f) => {
        document.fonts.add(f);
      })
      .catch((err) => {
        console.error("brand font failed to load, using fallback stack", err);
      })
      .finally(() => continueRender(handle));
  }, [fontFile, handle]);
}

/** Whip-pan in: the incoming shot slides in fast with motion blur over 6 frames (used on cuts that land on a beat). */
const WhipIn: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const frame = useCurrentFrame();
  const x = interpolate(frame, [0, 6], [420, 0], { extrapolateRight: "clamp", easing: (t) => 1 - Math.pow(1 - t, 3) });
  const blur = interpolate(frame, [0, 6], [18, 0], { extrapolateRight: "clamp" });
  return <AbsoluteFill style={{ transform: `translateX(${x}px)`, filter: blur > 0.2 ? `blur(${blur}px)` : undefined }}>{children}</AbsoluteFill>;
};

const ShotView: React.FC<{ shot: RenderShot; brand: Brand; beats: number[] }> = (p) => {
  switch (p.shot.kind) {
    case "video":
      return <VideoShot {...p} />;
    case "still":
      return <StillShot {...p} />;
    case "product":
      return <ProductShot {...p} />;
    case "type":
      return <TypeCard {...p} />;
    default:
      return null;
  }
};

export const Ad: React.FC<RenderProps> = (props) => {
  const { fps, durationInFrames } = useVideoConfig();
  const { brand, beats = [], shots = [], endCard, captions } = props;
  useBrandFont(brand.fontFile);
  const toF = (s: number) => Math.round(s * fps);
  const endFrom = endCard ? toF(endCard.start) : durationInFrames;
  const endDur = endCard ? Math.max(1, Math.min(toF(endCard.duration), durationInFrames - endFrom)) : 0;

  return (
    <AbsoluteFill style={{ backgroundColor: brand.bg }}>
      {shots.map((shot) => {
        const from = toF(shot.start);
        const dur = Math.max(1, toF(shot.start + shot.duration) - from);
        if (from >= durationInFrames) return null;
        return (
          <Sequence key={shot.id} from={from} durationInFrames={dur} name={`${shot.kind}:${shot.id}`}>
            {(() => {
              const onBeat = shot.start > 0 && beats.some((b) => Math.abs(b - shot.start) < 0.1);
              // One colour grade over every photographic shot, so clips from different generations match.
              const graded = shot.kind !== "type" && props.grade ? (
                <AbsoluteFill style={{ filter: props.grade }}><ShotView shot={shot} brand={brand} beats={beats} /></AbsoluteFill>
              ) : (
                <ShotView shot={shot} brand={brand} beats={beats} />
              );
              return onBeat && props.whips ? <WhipIn>{graded}</WhipIn> : graded;
            })()}
            {shot.overlayText && shot.kind !== "type" ? (
              shot.overlayStyle === "hook" ? <HookText text={shot.overlayText} /> : <OverlayLabel text={shot.overlayText} brand={brand} />
            ) : null}
          </Sequence>
        );
      })}
      {shots.map((shot, i) => {
        if (i === 0 || shot.start <= 0) return null;
        const onBeat = beats.some((b) => Math.abs(b - shot.start) < 0.1);
        if (!onBeat) return null;
        return (
          <Sequence key={`flash-${shot.id}`} from={toF(shot.start)} durationInFrames={3} name="flash">
            <Flash />
          </Sequence>
        );
      })}
      {endCard && endFrom < durationInFrames ? (
        <Sequence from={endFrom} durationInFrames={endDur} name="end-card">
          <EndCard brand={brand} start={endCard.start} beats={beats} />
        </Sequence>
      ) : null}
      {captions ? <Captions captions={captions} brand={brand} hideFrom={endFrom} /> : null}
      {props.grain ? <Grain /> : null}
    </AbsoluteFill>
  );
};

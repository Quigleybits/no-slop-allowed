import React, { useEffect, useState } from "react";
import { AbsoluteFill, Sequence, continueRender, delayRender, staticFile, useVideoConfig } from "remotion";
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
            <ShotView shot={shot} brand={brand} beats={beats} />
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

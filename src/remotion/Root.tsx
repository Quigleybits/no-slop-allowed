import React from "react";
import { Composition } from "remotion";
import type { CalculateMetadataFunction } from "remotion";
import { Ad } from "./Ad.tsx";
import type { RenderProps } from "../phases/render-remotion.ts";

const defaultProps: RenderProps = {
  fps: 30,
  width: 1080,
  height: 1920,
  durationSec: 4,
  brand: { name: "Brand", line: "A line", cta: "Shop now", bg: "#111111", fg: "#ffffff", accent: "#ff3b30" },
  captions: { style: "none", words: [] },
  beats: [],
  shots: [{ id: "t", kind: "type", start: 0, duration: 2, text: "Hello *world*" }],
  endCard: { start: 2, duration: 2 },
};

const calculateMetadata: CalculateMetadataFunction<RenderProps> = ({ props }) => {
  const fps = props.fps || 30;
  return {
    fps,
    width: props.width || 1080,
    height: props.height || 1920,
    durationInFrames: Math.max(1, Math.round((props.durationSec || 1) * fps)),
  };
};

export const RemotionRoot: React.FC = () => (
  <Composition
    id="Ad"
    component={Ad as unknown as React.FC<Record<string, unknown>>}
    defaultProps={defaultProps as unknown as Record<string, unknown>}
    calculateMetadata={calculateMetadata as unknown as CalculateMetadataFunction<Record<string, unknown>>}
    fps={30}
    width={1080}
    height={1920}
    durationInFrames={120}
  />
);

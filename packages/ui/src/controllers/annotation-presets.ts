import type { Annotation, AnnotationColor, AnnotationPoint } from "@vellum-sdk/core";
import { clamp01 } from "./annotation-geometry.js";

export type StampPreset = "APPROVED" | "CONFIDENTIAL" | "DRAFT" | "REVIEWED";

export const STAMP_PRESETS: readonly StampPreset[] = [
  "APPROVED",
  "CONFIDENTIAL",
  "DRAFT",
  "REVIEWED",
];

// biome-ignore-start lint/style/useNamingConvention: StampPreset keys match XFDF icon names
const STAMP_COLORS: Record<StampPreset, AnnotationColor> = {
  APPROVED: { r: 22, g: 163, b: 74, a: 255 },
  CONFIDENTIAL: { r: 220, g: 38, b: 38, a: 255 },
  DRAFT: { r: 100, g: 116, b: 139, a: 255 },
  REVIEWED: { r: 37, g: 99, b: 235, a: 255 },
};
// biome-ignore-end lint/style/useNamingConvention: StampPreset keys match XFDF icon names

export function createStampAnnotation(
  id: string,
  pageIndex: number,
  point: AnnotationPoint,
  preset: StampPreset,
  label?: string,
  author: string | null = null,
): Annotation {
  const width = 0.2;
  const height = 0.06;
  return {
    id,
    pageIndex,
    rect: {
      x: clamp01(Math.min(1 - width, point.x - width / 2)),
      y: clamp01(Math.min(1 - height, point.y - height / 2)),
      width,
      height,
    },
    color: STAMP_COLORS[preset],
    author,
    createdAt: new Date().toISOString(),
    kind: { type: "stamp", label: label || preset },
  };
}

export function createWatermarkAnnotation(
  id: string,
  pageIndex: number,
  text: string,
  opacity = 0.18,
  rotationDeg = -35,
  author: string | null = null,
): Annotation {
  return {
    id,
    pageIndex,
    rect: { x: 0, y: 0, width: 1, height: 1 },
    color: { r: 100, g: 116, b: 139, a: 255 },
    author,
    createdAt: new Date().toISOString(),
    kind: { type: "watermark", text: text.trim() || "CONFIDENTIAL", opacity, rotationDeg },
  };
}

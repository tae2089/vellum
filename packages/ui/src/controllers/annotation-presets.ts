import {
  type Annotation,
  type AnnotationColor,
  type AnnotationPoint,
  isSafeAnnotationImageDataUrl,
} from "@vellum-sdk/core";
import { clamp01 } from "./annotation-geometry.js";

export type StampPreset = "APPROVED" | "CONFIDENTIAL" | "DRAFT" | "REVIEWED";

export interface CustomStampConfig {
  text: string;
  colorHex: string;
  imageDataUrl: string | null;
  imageAspect?: number;
  rotationDeg?: number;
}

export function createDefaultCustomStamp(): CustomStampConfig {
  return { text: "", colorHex: "#dc2626", imageDataUrl: null, rotationDeg: -6 };
}

export function parseHexColor(hex: string): AnnotationColor {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!m) return { r: 220, g: 38, b: 38, a: 255 };
  return {
    r: Number.parseInt(m[1] ?? "dc", 16),
    g: Number.parseInt(m[2] ?? "26", 16),
    b: Number.parseInt(m[3] ?? "26", 16),
    a: 255,
  };
}

export function colorToHex(color: AnnotationColor): string {
  const part = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, "0");
  return `#${part(color.r)}${part(color.g)}${part(color.b)}`;
}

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
  custom?: CustomStampConfig,
): Annotation {
  const customImage =
    custom?.imageDataUrl && isSafeAnnotationImageDataUrl(custom.imageDataUrl)
      ? custom.imageDataUrl
      : null;
  const customText = custom?.text.trim() ?? "";
  let width = 0.2;
  let height = 0.06;
  let color = STAMP_COLORS[preset];
  let stampLabel = label || preset;

  if (customImage) {
    const aspect = custom?.imageAspect && custom.imageAspect > 0 ? custom.imageAspect : 1;
    height = Math.max(0.04, Math.min(0.22, width / aspect));
    color = parseHexColor(custom?.colorHex ?? "#dc2626");
    stampLabel = customText || "STAMP";
  } else if (customText) {
    width = Math.max(0.16, Math.min(0.36, 0.08 + customText.length * 0.014));
    color = parseHexColor(custom?.colorHex ?? "#dc2626");
    stampLabel = customText;
  }

  const rotationField =
    custom?.rotationDeg !== undefined && custom.rotationDeg !== -6
      ? { rotationDeg: Math.max(-180, Math.min(180, Math.round(custom.rotationDeg))) }
      : {};
  return {
    id,
    pageIndex,
    rect: {
      x: clamp01(Math.min(1 - width, point.x - width / 2)),
      y: clamp01(Math.min(1 - height, point.y - height / 2)),
      width,
      height,
    },
    color,
    author,
    createdAt: new Date().toISOString(),
    kind: customImage
      ? { type: "stamp", label: stampLabel, imageDataUrl: customImage, ...rotationField }
      : { type: "stamp", label: stampLabel, ...rotationField },
  };
}

export {
  createShapeAnnotation,
  finishBoxDraft,
  isValidShapeRect,
  SHAPE_PRESETS,
  type ShapePreset,
} from "./annotation-shape-presets.js";

export function createDraftStamp(
  id: string,
  pageIndex: number,
  point: AnnotationPoint,
  preset: StampPreset,
  custom: CustomStampConfig,
): Annotation {
  return createStampAnnotation(id, pageIndex, point, preset, undefined, null, custom);
}

export function createWatermarkAnnotation(
  id: string,
  pageIndex: number,
  text: string,
  opacity = 0.18,
  rotationDeg = -35,
  author: string | null = null,
  color: AnnotationColor = { r: 100, g: 116, b: 139, a: 255 },
): Annotation {
  return {
    id,
    pageIndex,
    rect: { x: 0, y: 0, width: 1, height: 1 },
    color,
    author,
    createdAt: new Date().toISOString(),
    kind: { type: "watermark", text: text.trim() || "CONFIDENTIAL", opacity, rotationDeg },
  };
}

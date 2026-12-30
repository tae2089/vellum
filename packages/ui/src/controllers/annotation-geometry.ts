import type { AnnotationPoint, AnnotationRect, Rotation } from "@vellum-sdk/core";
import { scaleInkStrokeWidth } from "./touch-gesture-controller.js";

export const MIN_RECT_SIZE = 0.005;
const MIN_MARKUP_LINE_HEIGHT = 0.018;

function fitRectOrigin(origin: number, size: number): number {
  return Math.max(0, Math.min(origin, 1 - size));
}

/**
 * Allows horizontal drags along a text line to create highlight/underline/strikeOut
 * while still ignoring tiny accidental clicks (#582).
 */
export function normalizeMarkupRect(rect: AnnotationRect): AnnotationRect | null {
  if (rect.width < MIN_RECT_SIZE * 2 && rect.height < MIN_RECT_SIZE) return null;
  const normalized =
    rect.width >= MIN_RECT_SIZE * 2 && rect.height < MIN_MARKUP_LINE_HEIGHT
      ? {
          ...rect,
          y: fitRectOrigin(
            rect.y + rect.height / 2 - MIN_MARKUP_LINE_HEIGHT / 2,
            MIN_MARKUP_LINE_HEIGHT,
          ),
          height: MIN_MARKUP_LINE_HEIGHT,
        }
      : rect;
  return normalized.width < MIN_RECT_SIZE || normalized.height < MIN_RECT_SIZE ? null : normalized;
}

export function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function toUnrotatedPoint(point: AnnotationPoint, rotation: Rotation): AnnotationPoint {
  const x = clamp01(point.x);
  const y = clamp01(point.y);
  switch (rotation) {
    case 90:
      return { x: y, y: 1 - x };
    case 180:
      return { x: 1 - x, y: 1 - y };
    case 270:
      return { x: 1 - y, y: x };
    default:
      return { x, y };
  }
}

export function toDisplayPoint(point: AnnotationPoint, rotation: Rotation): AnnotationPoint {
  switch (rotation) {
    case 90:
      return { x: 1 - point.y, y: point.x };
    case 180:
      return { x: 1 - point.x, y: 1 - point.y };
    case 270:
      return { x: point.y, y: 1 - point.x };
    default:
      return { ...point };
  }
}

export function toDisplayRect(rect: AnnotationRect, rotation: Rotation): AnnotationRect {
  switch (rotation) {
    case 90:
      return {
        x: 1 - rect.y - rect.height,
        y: rect.x,
        width: rect.height,
        height: rect.width,
      };
    case 180:
      return {
        x: 1 - rect.x - rect.width,
        y: 1 - rect.y - rect.height,
        width: rect.width,
        height: rect.height,
      };
    case 270:
      return {
        x: rect.y,
        y: 1 - rect.x - rect.width,
        width: rect.height,
        height: rect.width,
      };
    default:
      return { ...rect };
  }
}

export function rectFromPoints(a: AnnotationPoint, b: AnnotationPoint): AnnotationRect {
  const minX = clamp01(Math.min(a.x, b.x));
  const minY = clamp01(Math.min(a.y, b.y));
  const maxX = clamp01(Math.max(a.x, b.x));
  const maxY = clamp01(Math.max(a.y, b.y));
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function draftInkWidth(pressures: readonly number[] = []) {
  return scaleInkStrokeWidth(0.004, pressures);
}

export function boundingRectFromPoints(points: AnnotationPoint[], strokeWidth = 0): AnnotationRect {
  if (points.length === 1) {
    // Keep the selection box inside the page without moving a dot at its edge.
    const size = Math.min(1, Math.max(MIN_RECT_SIZE, strokeWidth));
    const origin = (p: number) => fitRectOrigin(p - size / 2, size);
    return { x: origin(points[0].x), y: origin(points[0].y), width: size, height: size };
  }
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const pt of points) {
    minX = Math.min(minX, clamp01(pt.x));
    minY = Math.min(minY, clamp01(pt.y));
    maxX = Math.max(maxX, clamp01(pt.x));
    maxY = Math.max(maxY, clamp01(pt.y));
  }
  const width = Math.max(MIN_RECT_SIZE, maxX - minX);
  const height = Math.max(MIN_RECT_SIZE, maxY - minY);
  return { x: fitRectOrigin(minX, width), y: fitRectOrigin(minY, height), width, height };
}

/** Position within the displayed quad, measured along the axis across the line.
 * The bottom of a clockwise-rotated glyph moves to the left, top, then right. */
export function markupLine(type: "underline" | "strikeOut", rotation: Rotation, scale: number) {
  const vertical = rotation === 90 || rotation === 270;
  const offset = type === "strikeOut" ? 0.5 : rotation === 90 || rotation === 180 ? 0 : 1;
  return { vertical, offset, thickness: 2 * scale };
}

// Annotation rectangles already account for PDF /Rotate. The bitmap itself
// remains in PDF user space until it is painted on screen or on paper.
export function signatureRotation(view: Rotation, page: Rotation = 0) {
  const angle = (view + page) % 360;
  return { angle, swapped: angle === 90 || angle === 270 };
}

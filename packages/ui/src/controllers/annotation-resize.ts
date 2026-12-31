import type { Annotation, AnnotationPoint, AnnotationRect, Rotation } from "@vellum-sdk/core";
import { rectFromPoints, toDisplayRect, toUnrotatedPoint } from "./annotation-geometry.js";

const RESIZABLE_TYPES = new Set(["stamp", "signature", "rectangle", "cloud", "freeText", "redact"]);

const MIN_RESIZE_WIDTH = 0.04;
const MIN_RESIZE_HEIGHT = 0.025;

/** Returns true for box-based annotations that support bottom-right corner resizing. */
export function isResizableAnnotation(mark: Annotation): boolean {
  return RESIZABLE_TYPES.has(mark.kind.type);
}

function unrotateRect(display: AnnotationRect, rotation: Rotation): AnnotationRect {
  const a = toUnrotatedPoint({ x: display.x, y: display.y }, rotation);
  const b = toUnrotatedPoint(
    { x: display.x + display.width, y: display.y + display.height },
    rotation,
  );
  return rectFromPoints(a, b);
}

/**
 * Resizes a box-based annotation by a normalized delta in displayed page coordinates,
 * clamping to page bounds `[0, 1]` and optionally preserving its aspect ratio.
 */
export function resizeAnnotation(
  mark: Annotation,
  displayDelta: AnnotationPoint,
  rotation: Rotation,
  keepAspect: boolean,
): Annotation {
  const orig = toDisplayRect(mark.rect, rotation);
  const maxW = Math.max(MIN_RESIZE_WIDTH, 1 - orig.x);
  const maxH = Math.max(MIN_RESIZE_HEIGHT, 1 - orig.y);
  let nextW = Math.max(MIN_RESIZE_WIDTH, Math.min(maxW, orig.width + displayDelta.x));
  let nextH = Math.max(MIN_RESIZE_HEIGHT, Math.min(maxH, orig.height + displayDelta.y));

  if (keepAspect && orig.width > 0 && orig.height > 0) {
    const aspect = orig.width / orig.height;
    const scaleX = nextW / orig.width;
    const scaleY = nextH / orig.height;
    const useX = Math.abs(scaleX - 1) >= Math.abs(scaleY - 1);
    const rawScale = useX ? scaleX : scaleY;
    const minScale = Math.max(MIN_RESIZE_WIDTH / orig.width, MIN_RESIZE_HEIGHT / orig.height);
    const maxScale = Math.min(maxW / orig.width, maxH / orig.height);
    const clampedScale = Math.max(minScale, Math.min(maxScale, rawScale));
    nextW = orig.width * clampedScale;
    nextH = nextW / aspect;
  }

  return {
    ...mark,
    rect: unrotateRect({ x: orig.x, y: orig.y, width: nextW, height: nextH }, rotation),
  };
}

/** Normalizes a rotation angle into `[-180, 180]`, optionally snapping to 15° steps. */
export function normalizeStampAngle(deg: number, snap15 = false): number {
  if (!Number.isFinite(deg)) return 0;
  let norm = ((((deg + 180) % 360) + 360) % 360) - 180;
  if (snap15) norm = Math.round(norm / 15) * 15;
  else norm = Math.round(norm);
  return norm === -180 ? 180 : norm;
}

/** Returns a stamp annotation updated with a normalized `rotationDeg`. */
export function rotateStampAnnotation(mark: Annotation, rotationDeg: number): Annotation {
  if (mark.kind.type !== "stamp") return mark;
  return {
    ...mark,
    kind: { ...mark.kind, rotationDeg: normalizeStampAngle(rotationDeg) },
  };
}

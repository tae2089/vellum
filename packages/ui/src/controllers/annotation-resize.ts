import type { Annotation, AnnotationPoint, AnnotationRect, Rotation } from "@vellum-sdk/core";
import {
  boundingRectFromPoints,
  clamp01,
  rectFromPoints,
  toDisplayPoint,
  toDisplayRect,
  toUnrotatedPoint,
} from "./annotation-geometry.js";

export interface ResizeAnchor {
  x: -1 | 1;
  y: -1 | 1;
}

export interface ResizeHandle {
  x: number;
  y: number;
  cursor: string;
  anchor: ResizeAnchor;
}

const RESIZABLE_TYPES = new Set([
  "stamp",
  "signature",
  "rectangle",
  "cloud",
  "polygon",
  "arrow",
  "freeText",
  "redact",
]);

const ROTATABLE_TYPES = new Set(["stamp", "polygon", "arrow", "rectangle"]);

const MIN_RESIZE_WIDTH = 0.04;
const MIN_RESIZE_HEIGHT = 0.025;

/** Returns true for box-based and vector annotations that support corner resizing. */
export function isResizableAnnotation(mark: Annotation): boolean {
  return RESIZABLE_TYPES.has(mark.kind.type);
}

/** Returns true for annotations that display the bottom-center rotation handle. */
export function isRotatableAnnotation(mark: Annotation): boolean {
  return ROTATABLE_TYPES.has(mark.kind.type);
}

function unrotateRect(display: AnnotationRect, rotation: Rotation): AnnotationRect {
  const a = toUnrotatedPoint({ x: display.x, y: display.y }, rotation);
  const b = toUnrotatedPoint(
    { x: display.x + display.width, y: display.y + display.height },
    rotation,
  );
  return rectFromPoints(a, b);
}

function remapPoint(
  pt: AnnotationPoint,
  from: AnnotationRect,
  to: AnnotationRect,
): AnnotationPoint {
  const rx = from.width > 0 ? (pt.x - from.x) / from.width : 0.5;
  const ry = from.height > 0 ? (pt.y - from.y) / from.height : 0.5;
  return {
    x: clamp01(to.x + rx * to.width),
    y: clamp01(to.y + ry * to.height),
  };
}

function cursorForVector(dxPx: number, dyPx: number): string {
  const raw = (Math.atan2(dyPx, dxPx) * 180) / Math.PI;
  const deg = ((raw % 180) + 180) % 180;
  if (deg < 22.5 || deg >= 157.5) return "ew-resize";
  if (deg < 67.5) return "nwse-resize";
  if (deg < 112.5) return "ns-resize";
  return "nesw-resize";
}

function pickPolygonVertexIndex(len: number): number {
  if (len === 3) return 1;
  if (len === 4) return 2;
  if (len === 32) return 4;
  return Math.min(len - 1, Math.max(1, Math.round(len / 8)));
}

function displayedPageSize(rotation: Rotation, pageWidth: number, pageHeight: number) {
  return rotation % 180 === 0
    ? { dispW: pageWidth, dispH: pageHeight }
    : { dispW: pageHeight, dispH: pageWidth };
}

/**
 * Computes the normalized display coordinates, CSS resize cursor, and anchor sign
 * for an annotation's resize handle so it stays attached to rotated corners/vertices.
 */
export function resolveResizeHandle(
  mark: Annotation,
  rotation: Rotation,
  pageWidth = 600,
  pageHeight = 800,
): ResizeHandle {
  const box = toDisplayRect(mark.rect, rotation);
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const { dispW, dispH } = displayedPageSize(rotation, pageWidth, pageHeight);
  let hx = box.x + box.width;
  let hy = box.y + box.height;

  if (mark.kind.type === "stamp") {
    const hwPx = (mark.rect.width * pageWidth) / 2;
    const hhPx = (mark.rect.height * pageHeight) / 2;
    const rad = ((rotation + (mark.kind.rotationDeg ?? -6)) * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    hx = cx + (hwPx * cos - hhPx * sin) / dispW;
    hy = cy + (hwPx * sin + hhPx * cos) / dispH;
  } else if (mark.kind.type === "polygon" && mark.kind.vertices.length >= 2) {
    const pt = toDisplayPoint(
      mark.kind.vertices[pickPolygonVertexIndex(mark.kind.vertices.length)] ??
        mark.kind.vertices[0],
      rotation,
    );
    hx = pt.x;
    hy = pt.y;
  } else if (mark.kind.type === "arrow") {
    const pt = toDisplayPoint(mark.kind.end, rotation);
    hx = pt.x;
    hy = pt.y;
  }

  return {
    x: hx,
    y: hy,
    cursor: cursorForVector((hx - cx) * dispW, (hy - cy) * dispH),
    anchor: { x: hx >= cx ? 1 : -1, y: hy >= cy ? 1 : -1 },
  };
}

/** Projects a displayed drag delta onto a rotated stamp's local axes. */
export function projectStampResizeDelta(
  mark: Annotation,
  displayDelta: AnnotationPoint,
  rotation: Rotation,
  pageWidth = 600,
  pageHeight = 800,
): AnnotationPoint {
  if (mark.kind.type !== "stamp") return displayDelta;
  const { dispW, dispH } = displayedPageSize(rotation, pageWidth, pageHeight);
  const dxPx = displayDelta.x * dispW;
  const dyPx = displayDelta.y * dispH;
  const rad = ((rotation + (mark.kind.rotationDeg ?? -6)) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const localX = dxPx * cos + dyPx * sin;
  const localY = -dxPx * sin + dyPx * cos;
  return { x: localX / dispW, y: localY / dispH };
}

/**
 * Resizes a box-based or vector annotation by a normalized delta in displayed page coordinates,
 * clamping to page bounds `[0, 1]` and optionally preserving its aspect ratio.
 */
export function resizeAnnotation(
  mark: Annotation,
  displayDelta: AnnotationPoint,
  rotation: Rotation,
  keepAspect: boolean,
  anchor: ResizeAnchor = { x: 1, y: 1 },
): Annotation {
  const orig = toDisplayRect(mark.rect, rotation);
  const origRight = orig.x + orig.width;
  const origBottom = orig.y + orig.height;
  const maxW = Math.max(MIN_RESIZE_WIDTH, anchor.x >= 0 ? 1 - orig.x : origRight);
  const maxH = Math.max(MIN_RESIZE_HEIGHT, anchor.y >= 0 ? 1 - orig.y : origBottom);
  let nextW = Math.max(
    MIN_RESIZE_WIDTH,
    Math.min(maxW, orig.width + (anchor.x >= 0 ? displayDelta.x : -displayDelta.x)),
  );
  let nextH = Math.max(
    MIN_RESIZE_HEIGHT,
    Math.min(maxH, orig.height + (anchor.y >= 0 ? displayDelta.y : -displayDelta.y)),
  );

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

  const nextX = anchor.x >= 0 ? orig.x : origRight - nextW;
  const nextY = anchor.y >= 0 ? orig.y : origBottom - nextH;
  const nextRect = unrotateRect({ x: nextX, y: nextY, width: nextW, height: nextH }, rotation);
  if (mark.kind.type === "polygon") {
    return {
      ...mark,
      rect: nextRect,
      kind: {
        ...mark.kind,
        vertices: mark.kind.vertices.map((v) => remapPoint(v, mark.rect, nextRect)),
      },
    };
  }
  if (mark.kind.type === "arrow") {
    return {
      ...mark,
      rect: nextRect,
      kind: {
        ...mark.kind,
        start: remapPoint(mark.kind.start, mark.rect, nextRect),
        end: remapPoint(mark.kind.end, mark.rect, nextRect),
      },
    };
  }
  return { ...mark, rect: nextRect };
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

function rotatePointAround(
  pt: AnnotationPoint,
  cx: number,
  cy: number,
  rad: number,
  pageWidth = 1,
  pageHeight = 1,
): AnnotationPoint {
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = (pt.x - cx) * pageWidth;
  const dy = (pt.y - cy) * pageHeight;
  return {
    x: clamp01(cx + (dx * cos - dy * sin) / pageWidth),
    y: clamp01(cy + (dx * sin + dy * cos) / pageHeight),
  };
}

/**
 * Rotates a stamp (`rotationDeg`) or vector/box shape (`polygon`, `arrow`, `rectangle`)
 * by `deltaDeg` around its center in physical page coordinates (`pageWidth × pageHeight`).
 * Rectangles convert into a rotated 4-vertex polygon so PDF save and XFDF export remain
 * intact without schema changes.
 */
export function rotateAnnotation(
  mark: Annotation,
  angleDeg: number,
  deltaDeg = 0,
  pageWidth = 1,
  pageHeight = 1,
): Annotation {
  if (mark.kind.type === "stamp") return rotateStampAnnotation(mark, angleDeg);
  const cx = mark.rect.x + mark.rect.width / 2;
  const cy = mark.rect.y + mark.rect.height / 2;
  const rad = (deltaDeg * Math.PI) / 180;
  if (mark.kind.type === "polygon") {
    const vertices = mark.kind.vertices.map((v) =>
      rotatePointAround(v, cx, cy, rad, pageWidth, pageHeight),
    );
    return {
      ...mark,
      rect: boundingRectFromPoints(vertices),
      kind: { ...mark.kind, vertices },
    };
  }
  if (mark.kind.type === "arrow") {
    const start = rotatePointAround(mark.kind.start, cx, cy, rad, pageWidth, pageHeight);
    const end = rotatePointAround(mark.kind.end, cx, cy, rad, pageWidth, pageHeight);
    return {
      ...mark,
      rect: boundingRectFromPoints([start, end]),
      kind: { ...mark.kind, start, end },
    };
  }
  if (mark.kind.type === "rectangle") {
    const { x, y, width, height } = mark.rect;
    const corners: AnnotationPoint[] = [
      { x, y },
      { x: x + width, y },
      { x: x + width, y: y + height },
      { x, y: y + height },
    ];
    const vertices = corners.map((c) => rotatePointAround(c, cx, cy, rad, pageWidth, pageHeight));
    return {
      ...mark,
      rect: boundingRectFromPoints(vertices),
      kind: { type: "polygon", vertices, strokeWidth: mark.kind.strokeWidth },
    };
  }
  return mark;
}

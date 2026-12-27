import type {
  Annotation,
  AnnotationPoint,
  AnnotationRect,
  RedactionRegion,
} from "../annotation-types.js";

function rectsOverlap(a: AnnotationRect, b: AnnotationRect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function pointInRect(pt: AnnotationPoint, rect: AnnotationRect): boolean {
  return (
    pt.x >= rect.x && pt.x <= rect.x + rect.width && pt.y >= rect.y && pt.y <= rect.y + rect.height
  );
}

function onSegment(
  px: number,
  py: number,
  qx: number,
  qy: number,
  rx: number,
  ry: number,
): boolean {
  return (
    qx <= Math.max(px, rx) &&
    qx >= Math.min(px, rx) &&
    qy <= Math.max(py, ry) &&
    qy >= Math.min(py, ry)
  );
}

function segmentsCross(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const cross = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
    (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const d1 = cross(cx, cy, dx, dy, ax, ay);
  const d2 = cross(cx, cy, dx, dy, bx, by);
  const d3 = cross(ax, ay, bx, by, cx, cy);
  const d4 = cross(ax, ay, bx, by, dx, dy);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true;
  }
  const eps = 1e-12;
  return (
    (Math.abs(d1) <= eps && onSegment(cx, cy, ax, ay, dx, dy)) ||
    (Math.abs(d2) <= eps && onSegment(cx, cy, bx, by, dx, dy)) ||
    (Math.abs(d3) <= eps && onSegment(ax, ay, cx, cy, bx, by)) ||
    (Math.abs(d4) <= eps && onSegment(ax, ay, dx, dy, bx, by))
  );
}

function segmentIntersectsRect(
  a: AnnotationPoint,
  b: AnnotationPoint,
  rect: AnnotationRect,
): boolean {
  if (pointInRect(a, rect) || pointInRect(b, rect)) return true;
  const minX = rect.x;
  const minY = rect.y;
  const maxX = rect.x + rect.width;
  const maxY = rect.y + rect.height;
  return (
    segmentsCross(a.x, a.y, b.x, b.y, minX, minY, maxX, minY) ||
    segmentsCross(a.x, a.y, b.x, b.y, maxX, minY, maxX, maxY) ||
    segmentsCross(a.x, a.y, b.x, b.y, maxX, maxY, minX, maxY) ||
    segmentsCross(a.x, a.y, b.x, b.y, minX, maxY, minX, minY)
  );
}

function polylineIntersectsRect(
  points: readonly AnnotationPoint[],
  rect: AnnotationRect,
  closed = false,
): boolean {
  if (points.length === 0) return false;
  if (points.length === 1) return pointInRect(points[0], rect);
  for (let i = 0; i < points.length - 1; i++) {
    if (segmentIntersectsRect(points[i], points[i + 1], rect)) return true;
  }
  if (closed && points.length > 2) {
    return segmentIntersectsRect(points[points.length - 1], points[0], rect);
  }
  return false;
}

function annotationIntersectsRect(annot: Annotation, rect: AnnotationRect): boolean {
  const { kind } = annot;
  if (kind.type === "redact") return false;
  if (kind.type === "watermark") return rect.width > 0 && rect.height > 0;
  if (rectsOverlap(annot.rect, rect)) return true;
  switch (kind.type) {
    case "highlight":
    case "underline":
    case "strikeOut":
      return kind.quads.some((q) => rectsOverlap(q, rect));
    case "ink":
      return kind.strokes.some((stroke) => polylineIntersectsRect(stroke, rect));
    case "arrow":
      return segmentIntersectsRect(kind.start, kind.end, rect);
    case "polygon":
      return polylineIntersectsRect(kind.vertices, rect, kind.closed !== false);
    case "callout": {
      const targetCenter = {
        x: annot.rect.x + annot.rect.width / 2,
        y: annot.rect.y + annot.rect.height / 2,
      };
      return (
        segmentIntersectsRect(kind.anchor, kind.knee, rect) ||
        segmentIntersectsRect(kind.knee, targetCenter, rect)
      );
    }
    default:
      return false;
  }
}

/**
 * Returns true when an annotation (regardless of whether it came from the PDF,
 * viewer UI, or XFDF import) overlaps any redaction region on the same page (#1589).
 * Redaction mark annotations themselves are excluded so applied masks stay visible.
 */
export function annotationIntersectsRedactions(
  annot: Annotation,
  regions: readonly RedactionRegion[],
): boolean {
  if (annot.kind.type === "redact") return false;
  for (const region of regions) {
    if (region.pageIndex === annot.pageIndex && annotationIntersectsRect(annot, region.rect)) {
      return true;
    }
  }
  return false;
}

export function rotateAnnotationForHistory(
  annot: Annotation,
  deltaDegrees: 90 | 180 | 270,
): Annotation {
  const rotPt = (pt: AnnotationPoint): AnnotationPoint => {
    if (deltaDegrees === 90) return { x: clamp01(1 - pt.y), y: clamp01(pt.x) };
    if (deltaDegrees === 180) return { x: clamp01(1 - pt.x), y: clamp01(1 - pt.y) };
    return { x: clamp01(pt.y), y: clamp01(1 - pt.x) };
  };
  const rotRect = (r: AnnotationRect): AnnotationRect => {
    if (deltaDegrees === 90) {
      return {
        x: clamp01(1 - (r.y + r.height)),
        y: clamp01(r.x),
        width: r.height,
        height: r.width,
      };
    }
    if (deltaDegrees === 180) {
      return {
        x: clamp01(1 - (r.x + r.width)),
        y: clamp01(1 - (r.y + r.height)),
        width: r.width,
        height: r.height,
      };
    }
    return { x: clamp01(r.y), y: clamp01(1 - (r.x + r.width)), width: r.height, height: r.width };
  };
  const rect = rotRect(annot.rect);
  const k = annot.kind;
  if (k.type === "highlight" || k.type === "underline" || k.type === "strikeOut") {
    return { ...annot, rect, kind: { ...k, quads: k.quads.map(rotRect) } };
  }
  if (k.type === "ink") {
    return { ...annot, rect, kind: { ...k, strokes: k.strokes.map((s) => s.map(rotPt)) } };
  }
  if (k.type === "arrow") {
    return { ...annot, rect, kind: { ...k, start: rotPt(k.start), end: rotPt(k.end) } };
  }
  if (k.type === "polygon") {
    return { ...annot, rect, kind: { ...k, vertices: k.vertices.map(rotPt) } };
  }
  if (k.type === "callout") {
    return { ...annot, rect, kind: { ...k, anchor: rotPt(k.anchor), knee: rotPt(k.knee) } };
  }
  return { ...annot, rect };
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

import type {
  Annotation,
  AnnotationKind,
  AnnotationPoint,
  AnnotationRect,
  Rotation,
} from "@vellum-sdk/core";

// A drag is a vector, so only the linear part of the inverse rotation applies.
function pageDelta({ x, y }: AnnotationPoint, rotation: Rotation): AnnotationPoint | undefined {
  if (!Number.isFinite(x) || !Number.isFinite(y) || (x === 0 && y === 0)) return;
  switch (rotation) {
    case 0:
      return { x, y };
    case 90:
      return { x: y, y: -x };
    case 180:
      return { x: -x, y: -y };
    case 270:
      return { x: -y, y: x };
  }
}

function* geometry({ rect, kind }: Annotation): Generator<AnnotationRect | AnnotationPoint> {
  yield rect;
  switch (kind.type) {
    case "highlight":
    case "underline":
    case "strikeOut":
      yield* kind.quads;
      break;
    case "polygon":
      yield* kind.vertices;
      break;
    case "ink":
      for (const stroke of kind.strokes) yield* stroke;
      break;
    case "callout":
      yield kind.anchor;
      yield kind.knee;
      break;
    case "arrow":
      yield kind.start;
      yield kind.end;
      break;
  }
}

function normalized(value: number) {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

function offset(value: number, min: number, max: number) {
  const clamped = Math.max(min, Math.min(max, value));
  // Repeated arrow keys at a decimal page edge must not add a rounding-only edit.
  return Math.abs(clamped) <= Number.EPSILON ? 0 : clamped;
}

// Intersect allowed offsets first. Clipping individual points would deform a
// stroke or detach a callout's leader from its text box.
function boundedDelta(mark: Annotation, delta: AnnotationPoint): AnnotationPoint | undefined {
  let left = -Infinity;
  let top = -Infinity;
  let right = Infinity;
  let bottom = Infinity;
  for (const point of geometry(mark)) {
    if (!normalized(point?.x) || !normalized(point?.y)) return;
    const { x, y } = point;
    const width = "width" in point ? point.width : 0;
    const height = "height" in point ? point.height : 0;
    if (!normalized(width) || !normalized(height)) return;
    left = Math.max(left, -x);
    top = Math.max(top, -y);
    right = Math.min(right, 1 - (x + width));
    bottom = Math.min(bottom, 1 - (y + height));
  }
  if (left > right || top > bottom) return;
  const x = offset(delta.x, left, right);
  const y = offset(delta.y, top, bottom);
  if (x !== 0 || y !== 0) return { x, y };
}

function moved<T extends AnnotationPoint>(point: T, delta: AnnotationPoint): T {
  return { ...point, x: point.x + delta.x, y: point.y + delta.y };
}

function moveKind(kind: AnnotationKind, delta: AnnotationPoint): AnnotationKind {
  const point = (p: AnnotationPoint) => moved(p, delta);
  switch (kind.type) {
    case "highlight":
    case "underline":
    case "strikeOut":
      return { ...kind, quads: kind.quads.map((rect) => moved(rect, delta)) };
    case "polygon":
      return { ...kind, vertices: kind.vertices.map(point) };
    case "ink":
      return { ...kind, strokes: kind.strokes.map((stroke) => stroke.map(point)) };
    case "callout":
      return { ...kind, anchor: point(kind.anchor), knee: point(kind.knee) };
    case "arrow":
      return { ...kind, start: point(kind.start), end: point(kind.end) };
    default:
      return kind;
  }
}

/** Move the whole annotation by a fraction of the displayed page size.
 * Identity means there is no edit to record in the document's history. */
export function translateAnnotation(
  mark: Annotation,
  delta: AnnotationPoint,
  rotation: Rotation,
): Annotation {
  const { kind } = mark;
  if (mark.inReplyTo || kind.type === "watermark" || (kind.type === "redact" && kind.applied)) {
    return mark;
  }
  const requested = pageDelta(delta, rotation);
  const shift = requested && boundedDelta(mark, requested);
  if (!shift) return mark;
  return { ...mark, rect: moved(mark.rect, shift), kind: moveKind(kind, shift) };
}

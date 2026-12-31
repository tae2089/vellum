import type {
  Annotation,
  AnnotationColor,
  AnnotationPoint,
  AnnotationRect,
} from "@vellum-sdk/core";

export type ShapePreset = "rectangle" | "ellipse" | "triangle" | "diamond" | "arrow" | "cloud";

export const SHAPE_PRESETS: readonly ShapePreset[] = [
  "rectangle",
  "ellipse",
  "triangle",
  "diamond",
  "arrow",
  "cloud",
];

const ELLIPSE_SEGMENTS = 32;
const SHAPE_STROKE_WIDTH = 0.004;

function buildEllipseVertices(rect: AnnotationRect): AnnotationPoint[] {
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const rx = rect.width / 2;
  const ry = rect.height / 2;
  const pts: AnnotationPoint[] = [];
  for (let i = 0; i < ELLIPSE_SEGMENTS; i++) {
    const angle = (i / ELLIPSE_SEGMENTS) * Math.PI * 2;
    pts.push({
      x: Number((cx + rx * Math.cos(angle)).toFixed(5)),
      y: Number((cy + ry * Math.sin(angle)).toFixed(5)),
    });
  }
  return pts;
}

/**
 * Creates a PDF shape annotation using existing `@vellum-sdk/core` kinds
 * (`rectangle`, `cloud`, `arrow`, and `polygon`) for full save & XFDF support.
 */
export function createShapeAnnotation(
  id: string,
  pageIndex: number,
  start: AnnotationPoint,
  end: AnnotationPoint,
  rect: AnnotationRect,
  preset: ShapePreset,
  color: AnnotationColor,
): Annotation {
  const base = { id, pageIndex, rect, color, author: null, createdAt: new Date().toISOString() };
  switch (preset) {
    case "cloud":
      return { ...base, kind: { type: "cloud", strokeWidth: SHAPE_STROKE_WIDTH } };
    case "arrow":
      return { ...base, kind: { type: "arrow", start, end, strokeWidth: SHAPE_STROKE_WIDTH } };
    case "triangle":
      return {
        ...base,
        kind: {
          type: "polygon",
          strokeWidth: SHAPE_STROKE_WIDTH,
          vertices: [
            { x: rect.x + rect.width / 2, y: rect.y },
            { x: rect.x + rect.width, y: rect.y + rect.height },
            { x: rect.x, y: rect.y + rect.height },
          ],
        },
      };
    case "diamond":
      return {
        ...base,
        kind: {
          type: "polygon",
          strokeWidth: SHAPE_STROKE_WIDTH,
          vertices: [
            { x: rect.x + rect.width / 2, y: rect.y },
            { x: rect.x + rect.width, y: rect.y + rect.height / 2 },
            { x: rect.x + rect.width / 2, y: rect.y + rect.height },
            { x: rect.x, y: rect.y + rect.height / 2 },
          ],
        },
      };
    case "ellipse":
      return {
        ...base,
        kind: {
          type: "polygon",
          strokeWidth: SHAPE_STROKE_WIDTH,
          vertices: buildEllipseVertices(rect),
        },
      };
    default:
      return {
        ...base,
        kind: { type: "rectangle", strokeWidth: SHAPE_STROKE_WIDTH, fill: null },
      };
  }
}

export function isValidShapeRect(
  rect: AnnotationRect,
  preset: ShapePreset,
  minSize: number,
): boolean {
  if (preset === "arrow") return Math.hypot(rect.width, rect.height) >= minSize;
  return rect.width >= minSize && rect.height >= minSize;
}

export function finishBoxDraft(input: {
  id: string;
  pageIndex: number;
  start: AnnotationPoint;
  end: AnnotationPoint;
  rect: AnnotationRect;
  isRedact: boolean;
  shape: ShapePreset;
  minSize: number;
  redactColor: AnnotationColor;
  shapeColor: AnnotationColor;
}): Annotation | null {
  const shape = input.isRedact ? "rectangle" : input.shape;
  if (!isValidShapeRect(input.rect, shape, input.minSize)) return null;
  if (input.isRedact) {
    return {
      id: input.id,
      pageIndex: input.pageIndex,
      rect: input.rect,
      color: input.redactColor,
      author: null,
      createdAt: new Date().toISOString(),
      kind: { type: "redact", overlayText: null, applied: false },
    };
  }
  return createShapeAnnotation(
    input.id,
    input.pageIndex,
    input.start,
    input.end,
    input.rect,
    shape,
    input.shapeColor,
  );
}

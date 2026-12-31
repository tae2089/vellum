import type {
  Annotation,
  AnnotationColor,
  AnnotationKind,
  AnnotationPoint,
  AnnotationRect,
  AnnotationStatus,
} from "../annotation-types.js";

// biome-ignore-start lint/style/useNamingConvention: Rust serde AnnotationKind variant fields use snake_case
type RustAnnotationKind =
  | { type: "highlight"; quads: AnnotationRect[] }
  | { type: "underline"; quads: AnnotationRect[] }
  | { type: "strikeOut"; quads: AnnotationRect[] }
  | { type: "ink"; strokes: AnnotationPoint[][]; stroke_width: number }
  | { type: "rectangle"; stroke_width: number; fill: AnnotationColor | null }
  | { type: "freeText"; text: string; font_size: number }
  | { type: "note"; contents: string }
  | { type: "redact"; overlay_text: string | null; applied: boolean }
  | { type: "signature"; image_data_url: string | null }
  | { type: "stamp"; label: string; image_data_url?: string | null; rotation_deg?: number }
  | { type: "watermark"; text: string; opacity: number; rotation_deg: number }
  | {
      type: "arrow";
      start: AnnotationPoint;
      end: AnnotationPoint;
      stroke_width: number;
      head?: string | null;
      tail?: string | null;
    }
  | { type: "cloud"; stroke_width: number }
  | { type: "polygon"; vertices: AnnotationPoint[]; stroke_width: number; closed?: boolean }
  | { type: "callout"; text: string; anchor: AnnotationPoint; knee: AnnotationPoint };

export interface RustAnnotation {
  id: string;
  pageIndex: number;
  rect: AnnotationRect;
  color: AnnotationColor;
  author: string | null;
  createdAt: string | null;
  inReplyTo?: string | null;
  status?: AnnotationStatus | null;
  /** A review note on a shape; a WASM build without the field drops it (#2466). */
  contents?: string;
  kind: RustAnnotationKind;
}

function toRustKind(kind: AnnotationKind): RustAnnotationKind {
  switch (kind.type) {
    case "ink":
      return { type: "ink", strokes: kind.strokes, stroke_width: kind.strokeWidth };
    case "rectangle":
      return { type: "rectangle", stroke_width: kind.strokeWidth, fill: kind.fill };
    case "freeText":
      return { type: "freeText", text: kind.text, font_size: kind.fontSize };
    case "redact":
      return { type: "redact", overlay_text: kind.overlayText, applied: kind.applied };
    case "signature":
      return { type: "signature", image_data_url: kind.imageDataUrl };
    case "stamp":
      return {
        type: "stamp",
        label: kind.label,
        ...(kind.imageDataUrl !== undefined ? { image_data_url: kind.imageDataUrl } : {}),
        ...(kind.rotationDeg !== undefined ? { rotation_deg: kind.rotationDeg } : {}),
      };
    case "watermark":
      return {
        type: "watermark",
        text: kind.text,
        opacity: kind.opacity,
        rotation_deg: kind.rotationDeg,
      };
    case "arrow":
      return {
        type: "arrow",
        start: kind.start,
        end: kind.end,
        stroke_width: kind.strokeWidth,
        ...(kind.head !== undefined ? { head: kind.head } : {}),
        ...(kind.tail !== undefined ? { tail: kind.tail } : {}),
      };
    case "cloud":
      return { type: "cloud", stroke_width: kind.strokeWidth };
    case "polygon":
      return {
        type: "polygon",
        vertices: kind.vertices,
        stroke_width: kind.strokeWidth,
        ...(kind.closed !== undefined ? { closed: kind.closed } : {}),
      };
    case "callout":
      return { type: "callout", text: kind.text, anchor: kind.anchor, knee: kind.knee };
    default:
      return kind;
  }
}
// biome-ignore-end lint/style/useNamingConvention: Rust serde AnnotationKind variant fields use snake_case

function fromRustKind(kind: RustAnnotationKind): AnnotationKind {
  switch (kind.type) {
    case "ink":
      return { type: "ink", strokes: kind.strokes, strokeWidth: kind.stroke_width };
    case "rectangle":
      return { type: "rectangle", strokeWidth: kind.stroke_width, fill: kind.fill };
    case "freeText":
      return { type: "freeText", text: kind.text, fontSize: kind.font_size };
    case "redact":
      return { type: "redact", overlayText: kind.overlay_text, applied: kind.applied };
    case "signature":
      return { type: "signature", imageDataUrl: kind.image_data_url };
    case "stamp":
      return {
        type: "stamp",
        label: kind.label,
        ...(kind.image_data_url !== undefined ? { imageDataUrl: kind.image_data_url } : {}),
        ...(kind.rotation_deg !== undefined ? { rotationDeg: kind.rotation_deg } : {}),
      };
    case "watermark":
      return {
        type: "watermark",
        text: kind.text,
        opacity: kind.opacity,
        rotationDeg: kind.rotation_deg,
      };
    case "arrow":
      return {
        type: "arrow",
        start: kind.start,
        end: kind.end,
        strokeWidth: kind.stroke_width,
        ...(kind.head !== undefined ? { head: kind.head } : {}),
        ...(kind.tail !== undefined ? { tail: kind.tail } : {}),
      };
    case "cloud":
      return { type: "cloud", strokeWidth: kind.stroke_width };
    case "polygon":
      return {
        type: "polygon",
        vertices: kind.vertices,
        strokeWidth: kind.stroke_width,
        ...(kind.closed !== undefined ? { closed: kind.closed } : {}),
      };
    case "callout":
      return { type: "callout", text: kind.text, anchor: kind.anchor, knee: kind.knee };
    default:
      return kind;
  }
}

export function toRustAnnotation(annotation: Annotation): RustAnnotation {
  return { ...annotation, kind: toRustKind(annotation.kind) };
}

export function fromRustAnnotation(annotation: RustAnnotation): Annotation {
  return { ...annotation, kind: fromRustKind(annotation.kind) };
}

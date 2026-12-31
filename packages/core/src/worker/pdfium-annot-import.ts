import {
  isSafeAnnotationImageDataUrl,
  MAX_ANNOTATION_IMAGE_DATA_URL_LEN,
} from "../annotation-image.js";
import type {
  Annotation,
  AnnotationColor,
  AnnotationRect,
  AnnotationStatus,
} from "../annotation-types.js";
import type { PageInfo } from "../types.js";
import {
  readAnnotColor,
  readAnnotInkStrokes,
  readAnnotInteriorColor,
  readAnnotLineEndpoints,
  readAnnotQuads,
  readAnnotRect,
  readAnnotString,
  readAnnotStrokeWidth,
  readAnnotVertices,
} from "./pdfium-annot-read.js";
import { readPdfNoteColor } from "./pdfium-note-appearance.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { withWasmBuffers } from "./wasm-memory.js";

const DEFAULT_COLOR: AnnotationColor = { r: 0, g: 102, b: 204, a: 255 };
const VALID_STATUSES = new Set<string>(["accepted", "rejected", "cancelled", "completed", "none"]);

export { readAnnotRect, readAnnotString };

export function parsePdfDateToIso(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const m = /^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Zz+-])?(\d{2})?'?(\d{2})?/.exec(
    trimmed,
  );
  if (!m) return trimmed;
  const year = m[1];
  const month = m[2] ?? "01";
  const day = m[3] ?? "01";
  const hour = m[4] ?? "00";
  const min = m[5] ?? "00";
  const sec = m[6] ?? "00";
  const sign = m[7];
  if (sign === "+" || sign === "-") {
    const tzH = m[8] ?? "00";
    const tzM = m[9] ?? "00";
    return `${year}-${month}-${day}T${hour}:${min}:${sec}${sign}${tzH}:${tzM}`;
  }
  return `${year}-${month}-${day}T${hour}:${min}:${sec}Z`;
}

export function parseFreeTextAppearance(da: string): {
  fontSize: number;
  color: AnnotationColor | null;
} {
  const sizeMatch = /(\d+(?:\.\d+)?)\s+Tf\b/.exec(da);
  const parsedSize = sizeMatch ? Number.parseFloat(sizeMatch[1] ?? "12") : 12;
  const fontSize = Number.isFinite(parsedSize) ? Math.max(6, Math.min(72, parsedSize)) : 12;
  const rgbMatch = /(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+rg\b/.exec(da);
  if (rgbMatch) {
    const toByte = (s: string | undefined) =>
      Math.max(0, Math.min(255, Math.round(Number.parseFloat(s ?? "0") * 255)));
    return {
      fontSize,
      color: { r: toByte(rgbMatch[1]), g: toByte(rgbMatch[2]), b: toByte(rgbMatch[3]), a: 255 },
    };
  }
  const grayMatch = /(\d+(?:\.\d+)?)\s+g\b/.exec(da);
  if (grayMatch) {
    const v = Math.max(0, Math.min(255, Math.round(Number.parseFloat(grayMatch[1] ?? "0") * 255)));
    return { fontSize, color: { r: v, g: v, b: v, a: 255 } };
  }
  return { fontSize, color: null };
}

export function parseAnnotStatus(raw: string): AnnotationStatus | null {
  const normalized = raw.trim().toLowerCase();
  return VALID_STATUSES.has(normalized) ? (normalized as AnnotationStatus) : null;
}

export function readAnnotReplyParentId(
  pdfium: PdfiumModule,
  page: number,
  annot: number,
  indexToId: ReadonlyMap<number, string>,
): string | null {
  if (
    typeof pdfium._FPDFAnnot_HasKey !== "function" ||
    typeof pdfium._FPDFAnnot_GetLinkedAnnot !== "function"
  ) {
    return null;
  }
  const linked = withWasmBuffers(pdfium, ({ utf8 }) => {
    const keyPtr = utf8("IRT", "annot read IRT");
    if (!pdfium._FPDFAnnot_HasKey?.(annot, keyPtr)) return 0;
    return pdfium._FPDFAnnot_GetLinkedAnnot?.(annot, keyPtr) ?? 0;
  });
  // Prefer the actual linked parent, including ids reassigned during a merge.
  if (!linked) return readAnnotString(pdfium, annot, "VellumInReplyTo").trim() || null;
  try {
    const parentNm = readAnnotString(pdfium, linked, "NM").trim();
    if (parentNm) return parentNm;
    if (typeof pdfium._FPDFPage_GetAnnotIndex === "function") {
      const idx = pdfium._FPDFPage_GetAnnotIndex(page, linked);
      if (idx >= 0) return indexToId.get(idx) ?? null;
    }
    return null;
  } finally {
    pdfium._FPDFPage_CloseAnnot(linked);
  }
}

export function resolveAnnotColor(
  pdfium: PdfiumModule,
  annot: number,
  overrideColor: AnnotationColor | null,
  dictionaryColor?: (annot: number) => AnnotationColor | null,
): AnnotationColor {
  if (overrideColor) return overrideColor;
  return readAnnotColor(pdfium, annot) ?? dictionaryColor?.(annot) ?? { ...DEFAULT_COLOR };
}

/** Whether a mark still has the colour it gets when none could be read. */
export function hasUnreadColor(pdfium: PdfiumModule, annot: number, color: AnnotationColor) {
  const { r, g, b, a } = DEFAULT_COLOR;
  if (color.r !== r || color.g !== g || color.b !== b || color.a !== a) return false;
  return readAnnotColor(pdfium, annot) === null;
}

export type ImportedPdfAnnotationEntry = {
  renderedSignature?: boolean;
  id: string;
  hasNm: boolean;
  pageIndex: number;
  annotIndex: number;
  /** The original square used dictionary colors without an appearance stream. */
  squareWithoutAppearance?: boolean;
  /** The imported line or polygon as JSON; equal as long as nobody edited it. */
  original?: string;
};

export type ImportedPdfAnnotationTracker = {
  entries: Map<string, ImportedPdfAnnotationEntry>;
  pagesChanged: boolean;
};

export function createAnnotationKindFromPdf(
  pdfium: PdfiumModule,
  page: number,
  annot: number,
  subtype: number,
  rect: AnnotationRect,
  pageInfo: PageInfo,
): { kind: Annotation["kind"]; colorOverride: AnnotationColor | null } | null {
  switch (subtype) {
    case 1:
      return {
        kind: { type: "note", contents: readAnnotString(pdfium, annot, "Contents") },
        colorOverride: readPdfNoteColor(pdfium, annot),
      };
    case 3: {
      const da = parseFreeTextAppearance(readAnnotString(pdfium, annot, "DA"));
      return {
        kind: {
          type: "freeText",
          text: readAnnotString(pdfium, annot, "Contents"),
          fontSize: da.fontSize,
        },
        colorOverride: da.color,
      };
    }
    case 4: {
      const { start, end } = readAnnotLineEndpoints(pdfium, page, annot, pageInfo, rect);
      return {
        kind: { type: "arrow", start, end, strokeWidth: readAnnotStrokeWidth(pdfium, annot) },
        colorOverride: null,
      };
    }
    case 5:
      return {
        kind: {
          type: "rectangle",
          strokeWidth: readAnnotStrokeWidth(pdfium, annot),
          fill: readAnnotInteriorColor(pdfium, annot),
        },
        colorOverride: null,
      };
    case 7:
    case 8: {
      const vertices = readAnnotVertices(pdfium, page, annot, pageInfo);
      // Without `/Vertices` (PDF 2.0 also has `/Path`) the shape is unknown and stays in the file.
      if (!vertices.length) return null;
      return {
        kind: {
          type: "polygon",
          vertices,
          strokeWidth: readAnnotStrokeWidth(pdfium, annot),
          closed: subtype === 7,
        },
        colorOverride: null,
      };
    }
    case 9:
      return {
        kind: { type: "highlight", quads: readAnnotQuads(pdfium, page, annot, pageInfo, rect) },
        colorOverride: null,
      };
    case 10:
      return {
        kind: { type: "underline", quads: readAnnotQuads(pdfium, page, annot, pageInfo, rect) },
        colorOverride: null,
      };
    case 12:
      return {
        kind: { type: "strikeOut", quads: readAnnotQuads(pdfium, page, annot, pageInfo, rect) },
        colorOverride: null,
      };
    case 13:
      if (readAnnotString(pdfium, annot, "VellumType", 32) === "Signature") {
        const imageDataUrl = readAnnotString(
          pdfium,
          annot,
          "VellumImage",
          MAX_ANNOTATION_IMAGE_DATA_URL_LEN,
        );
        if (isSafeAnnotationImageDataUrl(imageDataUrl))
          return { kind: { type: "signature", imageDataUrl }, colorOverride: null };
      }
      if (readAnnotString(pdfium, annot, "VellumType", 32) === "Watermark") {
        const opacity = Number.parseFloat(readAnnotString(pdfium, annot, "VellumOpacity"));
        const rotationDeg = Number.parseFloat(readAnnotString(pdfium, annot, "VellumRotation"));
        if (opacity >= 0 && opacity <= 1 && Number.isFinite(rotationDeg))
          return {
            kind: {
              type: "watermark",
              opacity,
              rotationDeg,
              text: readAnnotString(pdfium, annot, "Contents"),
            },
            colorOverride: null,
          };
      }
      return {
        kind: { type: "stamp", label: readAnnotString(pdfium, annot, "Contents") || "STAMP" },
        colorOverride: null,
      };
    case 15:
      return {
        kind: {
          type: "ink",
          strokes: readAnnotInkStrokes(pdfium, page, annot, pageInfo),
          strokeWidth: readAnnotStrokeWidth(pdfium, annot),
        },
        colorOverride: null,
      };
    default:
      return null;
  }
}

import type { AnnotationColor, AnnotationPoint, AnnotationRect } from "../annotation-types.js";
import type { PageInfo } from "../types.js";
import { pdfRectToNormalized } from "./pdfium-coords.js";
import { keptStampRect, STAMP_RECT_KEY } from "./pdfium-stamp-rect.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { withWasmBuffers } from "./wasm-memory.js";

const FPDFANNOT_COLORTYPE_COLOR = 0;
const FPDFANNOT_COLORTYPE_INTERIOR_COLOR = 1;
const DEFAULT_STROKE_WIDTH_PT = 2;

export function readAnnotString(
  pdfium: PdfiumModule,
  annot: number,
  key: string,
  maxChars = Number.POSITIVE_INFINITY,
): string {
  if (typeof pdfium._FPDFAnnot_GetStringValue !== "function") return "";
  return withWasmBuffers(pdfium, ({ malloc, utf8 }) => {
    const keyPtr = utf8(key, `annot read key ${key}`);
    const byteLen = pdfium._FPDFAnnot_GetStringValue?.(annot, keyPtr, 0, 0) ?? 0;
    if (byteLen <= 2 || byteLen > 2 * (maxChars + 1)) return "";
    const bufPtr = malloc(byteLen, `annot read value ${key}`);
    const written = pdfium._FPDFAnnot_GetStringValue?.(annot, keyPtr, bufPtr, byteLen) ?? 0;
    if (written <= 2) return "";
    const codeUnits = Math.floor(written / 2) - 1;
    let out = "";
    for (let i = 0; i < codeUnits; i++) {
      const lo = pdfium.HEAPU8[bufPtr + i * 2] ?? 0;
      const hi = pdfium.HEAPU8[bufPtr + i * 2 + 1] ?? 0;
      out += String.fromCharCode(lo | (hi << 8));
    }
    return out;
  });
}

export function readAnnotColor(
  pdfium: PdfiumModule,
  annot: number,
  colorType: number = FPDFANNOT_COLORTYPE_COLOR,
): AnnotationColor | null {
  if (typeof pdfium._FPDFAnnot_GetColor !== "function") return null;
  return withWasmBuffers(pdfium, ({ malloc }) => {
    const ptr = malloc(16, "annot read color");
    const ok = pdfium._FPDFAnnot_GetColor?.(annot, colorType, ptr, ptr + 4, ptr + 8, ptr + 12) ?? 0;
    if (!ok) return null;
    const base = ptr >> 2;
    const clamp = (v: number) => Math.max(0, Math.min(255, v));
    return {
      r: clamp(pdfium.HEAP32[base] ?? 0),
      g: clamp(pdfium.HEAP32[base + 1] ?? 0),
      b: clamp(pdfium.HEAP32[base + 2] ?? 0),
      a: clamp(pdfium.HEAP32[base + 3] ?? 255),
    };
  });
}

export function readAnnotInteriorColor(
  pdfium: PdfiumModule,
  annot: number,
): AnnotationColor | null {
  // PDFium answers black when there is no `/IC`, which would fill a border-only shape (#2465).
  if (!hasAnnotKey(pdfium, annot, "IC")) return null;
  return readAnnotColor(pdfium, annot, FPDFANNOT_COLORTYPE_INTERIOR_COLOR);
}

/** Without `_FPDFAnnot_HasKey` the key cannot be ruled out, so it counts as present. */
export function hasAnnotKey(pdfium: PdfiumModule, annot: number, key: string): boolean {
  if (typeof pdfium._FPDFAnnot_HasKey !== "function") return true;
  return withWasmBuffers(pdfium, ({ utf8 }) =>
    Boolean(pdfium._FPDFAnnot_HasKey?.(annot, utf8(key, `annot has ${key}`))),
  );
}

export function readAnnotStrokeWidth(pdfium: PdfiumModule, annot: number): number {
  if (typeof pdfium._FPDFAnnot_GetBorder !== "function") return DEFAULT_STROKE_WIDTH_PT;
  return withWasmBuffers(pdfium, ({ malloc }) => {
    const ptr = malloc(12, "annot read border");
    const ok = pdfium._FPDFAnnot_GetBorder?.(annot, ptr, ptr + 4, ptr + 8) ?? 0;
    const width = ok ? (pdfium.HEAPF32[(ptr + 8) >> 2] ?? 0) : 0;
    return Number.isFinite(width) && width > 0 ? width : DEFAULT_STROKE_WIDTH_PT;
  });
}

export function readAnnotRect(
  pdfium: PdfiumModule,
  page: number,
  annot: number,
  pageInfo: PageInfo,
): AnnotationRect | null {
  return withWasmBuffers(pdfium, ({ malloc }) => {
    const rectPtr = malloc(16, "annot read rect");
    if (!pdfium._FPDFAnnot_GetRect(annot, rectPtr)) return null;
    const base = rectPtr >> 2;
    let left = pdfium.HEAPF32[base] ?? 0;
    let bottom = pdfium.HEAPF32[base + 1] ?? 0;
    let right = pdfium.HEAPF32[base + 2] ?? 0;
    let top = pdfium.HEAPF32[base + 3] ?? 0;
    if (![left, bottom, right, top].every(Number.isFinite)) return null;
    // A tilted stamp's `/Rect` also holds its corners; the box itself is kept beside it (#3754).
    const kept = keptStampRect(readAnnotString(pdfium, annot, STAMP_RECT_KEY), [
      Math.min(left, right),
      Math.min(bottom, top),
      Math.max(left, right),
      Math.max(bottom, top),
    ]);
    if (kept) [left, bottom, right, top] = kept;
    const norm = pdfRectToNormalized(pdfium, page, left, top, right, bottom, pageInfo);
    return { x: norm.left, y: norm.top, width: norm.width, height: norm.height };
  });
}

export function pdfPointToNormalized(
  pdfium: PdfiumModule,
  page: number,
  x: number,
  y: number,
  pageInfo: PageInfo,
): AnnotationPoint {
  const norm = pdfRectToNormalized(pdfium, page, x, y, x, y, pageInfo);
  return { x: norm.left, y: norm.top };
}

export function readAnnotQuads(
  pdfium: PdfiumModule,
  page: number,
  annot: number,
  pageInfo: PageInfo,
  fallbackRect: AnnotationRect,
): AnnotationRect[] {
  if (
    typeof pdfium._FPDFAnnot_CountAttachmentPoints !== "function" ||
    typeof pdfium._FPDFAnnot_GetAttachmentPoints !== "function"
  ) {
    return [fallbackRect];
  }
  const count = pdfium._FPDFAnnot_CountAttachmentPoints(annot);
  if (count <= 0) return [fallbackRect];
  return withWasmBuffers(pdfium, ({ malloc }) => {
    const quadPtr = malloc(32, "annot read quad");
    const base = quadPtr >> 2;
    const quads: AnnotationRect[] = [];
    for (let i = 0; i < count; i++) {
      if (!pdfium._FPDFAnnot_GetAttachmentPoints?.(annot, i, quadPtr)) continue;
      const xs = [
        pdfium.HEAPF32[base] ?? 0,
        pdfium.HEAPF32[base + 2] ?? 0,
        pdfium.HEAPF32[base + 4] ?? 0,
        pdfium.HEAPF32[base + 6] ?? 0,
      ];
      const ys = [
        pdfium.HEAPF32[base + 1] ?? 0,
        pdfium.HEAPF32[base + 3] ?? 0,
        pdfium.HEAPF32[base + 5] ?? 0,
        pdfium.HEAPF32[base + 7] ?? 0,
      ];
      if (![...xs, ...ys].every(Number.isFinite)) continue;
      const norm = pdfRectToNormalized(
        pdfium,
        page,
        Math.min(...xs),
        Math.max(...ys),
        Math.max(...xs),
        Math.min(...ys),
        pageInfo,
      );
      quads.push({ x: norm.left, y: norm.top, width: norm.width, height: norm.height });
    }
    return quads.length > 0 ? quads : [fallbackRect];
  });
}

export function readAnnotInkStrokes(
  pdfium: PdfiumModule,
  page: number,
  annot: number,
  pageInfo: PageInfo,
): AnnotationPoint[][] {
  if (
    typeof pdfium._FPDFAnnot_GetInkListCount !== "function" ||
    typeof pdfium._FPDFAnnot_GetInkListPath !== "function"
  ) {
    return [];
  }
  const strokeCount = pdfium._FPDFAnnot_GetInkListCount(annot);
  const strokes: AnnotationPoint[][] = [];
  for (let i = 0; i < strokeCount; i++) {
    const ptCount = pdfium._FPDFAnnot_GetInkListPath(annot, i, 0, 0);
    if (ptCount <= 0) continue;
    const pts = withWasmBuffers(pdfium, ({ malloc }) => {
      const bufPtr = malloc(ptCount * 8, "annot read ink path");
      const read = pdfium._FPDFAnnot_GetInkListPath?.(annot, i, bufPtr, ptCount) ?? 0;
      const base = bufPtr >> 2;
      const out: AnnotationPoint[] = [];
      for (let j = 0; j < read; j++) {
        const x = pdfium.HEAPF32[base + j * 2] ?? 0;
        const y = pdfium.HEAPF32[base + j * 2 + 1] ?? 0;
        if (Number.isFinite(x) && Number.isFinite(y)) {
          out.push(pdfPointToNormalized(pdfium, page, x, y, pageInfo));
        }
      }
      return out;
    });
    if (pts.length > 0) strokes.push(pts);
  }
  return strokes;
}

export function readAnnotVertices(
  pdfium: PdfiumModule,
  page: number,
  annot: number,
  pageInfo: PageInfo,
): AnnotationPoint[] {
  if (typeof pdfium._FPDFAnnot_GetVertices !== "function") return [];
  const count = pdfium._FPDFAnnot_GetVertices(annot, 0, 0);
  if (count <= 0) return [];
  return withWasmBuffers(pdfium, ({ malloc }) => {
    const bufPtr = malloc(count * 8, "annot read vertices");
    const read = pdfium._FPDFAnnot_GetVertices?.(annot, bufPtr, count) ?? 0;
    const base = bufPtr >> 2;
    const out: AnnotationPoint[] = [];
    for (let i = 0; i < read; i++) {
      const x = pdfium.HEAPF32[base + i * 2] ?? 0;
      const y = pdfium.HEAPF32[base + i * 2 + 1] ?? 0;
      if (Number.isFinite(x) && Number.isFinite(y)) {
        out.push(pdfPointToNormalized(pdfium, page, x, y, pageInfo));
      }
    }
    return out;
  });
}

export function readAnnotLineEndpoints(
  pdfium: PdfiumModule,
  page: number,
  annot: number,
  pageInfo: PageInfo,
  fallbackRect: AnnotationRect,
): { start: AnnotationPoint; end: AnnotationPoint } {
  if (typeof pdfium._FPDFAnnot_GetLine === "function") {
    const pair = withWasmBuffers(pdfium, ({ malloc }) => {
      const ptr = malloc(16, "annot read line");
      if (!pdfium._FPDFAnnot_GetLine?.(annot, ptr, ptr + 8)) return null;
      const base = ptr >> 2;
      const vals = [
        pdfium.HEAPF32[base] ?? 0,
        pdfium.HEAPF32[base + 1] ?? 0,
        pdfium.HEAPF32[base + 2] ?? 0,
        pdfium.HEAPF32[base + 3] ?? 0,
      ];
      if (!vals.every(Number.isFinite)) return null;
      return {
        start: pdfPointToNormalized(pdfium, page, vals[0], vals[1], pageInfo),
        end: pdfPointToNormalized(pdfium, page, vals[2], vals[3], pageInfo),
      };
    });
    if (pair) return pair;
  }
  return {
    start: { x: fallbackRect.x, y: fallbackRect.y + fallbackRect.height },
    end: { x: fallbackRect.x + fallbackRect.width, y: fallbackRect.y },
  };
}

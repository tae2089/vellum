import { isArrowEnding, resolveLineEndings } from "../annotation-line-endings.js";
import type { Annotation } from "../annotation-types.js";
import { arrowWings, MIN_STROKE_WIDTH_PT } from "./pdfium-annot-stroke-extent.js";
import type { PdfBox } from "./pdfium-redaction.js";
import type { PdfiumModule } from "./pdfium-types.js";
import {
  prepareAnnotationImagesWithBudget,
  type StampImageBudgetOptions,
} from "./stamp-image-budget.js";
import { checkedMalloc } from "./wasm-memory.js";

const FPDF_BITMAP_BGRA = 4;

export interface DecodedRasterImage {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
export interface AppearancePdfiumModule extends PdfiumModule {
  _FPDFPageObj_CreateNewPath?: (x: number, y: number) => number;
  _FPDFPath_MoveTo?: (path: number, x: number, y: number) => number;
  _FPDFPath_LineTo?: (path: number, x: number, y: number) => number;
  _FPDFPath_BezierTo?: (
    path: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    x3: number,
    y3: number,
  ) => number;
  _FPDFPath_Close?: (path: number) => number;
  _FPDFPageObj_SetLineJoin?: (obj: number, join: number) => number;
  _FPDFPageObj_SetLineCap?: (obj: number, cap: number) => number;
  _FPDFPageObj_SetStrokeColor?: (obj: number, r: number, g: number, b: number, a: number) => number;
  _FPDFPageObj_SetStrokeWidth?: (obj: number, width: number) => number;
  _FPDFPageObj_NewImageObj?: (doc: number) => number;
  _FPDFImageObj_SetBitmap?: (
    pages: number,
    count: number,
    imageObj: number,
    bitmap: number,
  ) => number;
  _FPDFImageObj_SetMatrix?: (
    imageObj: number,
    a: number,
    b: number,
    c: number,
    d: number,
    e: number,
    f: number,
  ) => number;
  _FPDFText_LoadFont?: (
    doc: number,
    dataPtr: number,
    size: number,
    fontType: number,
    cid: number,
  ) => number;
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

export function isNonAsciiText(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0x7f) return true;
  }
  return false;
}

/**
 * Validates headers before pixel decoding, enforces per-image and total-save pixel
 * budgets (`VellumError`), processes images sequentially releasing each bitmap/canvas,
 * and deduplicates identical raster payloads (#1384, #1385).
 */
export async function prepareAnnotationImages(
  annotations: Annotation[],
  options?: StampImageBudgetOptions,
): Promise<Map<string, DecodedRasterImage>> {
  const result = await prepareAnnotationImagesWithBudget(annotations, options);
  return result.images;
}

function rgbaToBgra(src: Uint8ClampedArray): Uint8Array {
  const dst = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i += 4) {
    dst[i] = src[i + 2] ?? 0;
    dst[i + 1] = src[i + 1] ?? 0;
    dst[i + 2] = src[i] ?? 0;
    dst[i + 3] = src[i + 3] ?? 255;
  }
  return dst;
}

/** Embeds a decoded RGBA raster image into a PDFium image page object positioned in `box`. */
export function createImageObjFromRgba(
  pdfium: AppearancePdfiumModule,
  docHandle: number,
  box: PdfBox,
  image: DecodedRasterImage,
): number {
  if (
    !docHandle ||
    image.width <= 0 ||
    image.height <= 0 ||
    typeof pdfium._FPDFPageObj_NewImageObj !== "function" ||
    typeof pdfium._FPDFImageObj_SetBitmap !== "function" ||
    typeof pdfium._FPDFImageObj_SetMatrix !== "function"
  ) {
    return 0;
  }
  const bgra = rgbaToBgra(image.rgba);
  const bufPtr = checkedMalloc(pdfium, bgra.byteLength, "annot image bgra");
  let bitmap = 0;
  try {
    pdfium.HEAPU8.set(bgra, bufPtr);
    bitmap = pdfium._FPDFBitmap_CreateEx(
      image.width,
      image.height,
      FPDF_BITMAP_BGRA,
      bufPtr,
      image.width * 4,
    );
    if (!bitmap) return 0;
    const imgObj = pdfium._FPDFPageObj_NewImageObj(docHandle);
    if (!imgObj) return 0;
    if (!pdfium._FPDFImageObj_SetBitmap(0, 0, imgObj, bitmap)) {
      pdfium._FPDFPageObj_Destroy(imgObj);
      return 0;
    }
    const w = Math.max(1, box.right - box.left);
    const h = Math.max(1, box.top - box.bottom);
    pdfium._FPDFImageObj_SetMatrix(imgObj, w, 0, 0, h, box.left, box.bottom);
    return imgObj;
  } finally {
    if (bitmap) pdfium._FPDFBitmap_Destroy(bitmap);
    pdfium._free(bufPtr);
  }
}

export { resolveStrokeWidthPt } from "../annotation-stroke.js";

/** Builds a stroked shaft with an arrow head at each end whose `/LE` name asks for one. */
export function buildArrowObjects(
  pdfium: AppearancePdfiumModule,
  start: { x: number; y: number },
  end: { x: number; y: number },
  color: Annotation["color"],
  strokeWidth: number,
  endings = resolveLineEndings({}),
): number[] {
  if (
    typeof pdfium._FPDFPageObj_CreateNewPath !== "function" ||
    typeof pdfium._FPDFPath_LineTo !== "function"
  ) {
    return [];
  }
  const width = Math.max(MIN_STROKE_WIDTH_PT, strokeWidth);
  const shaft = pdfium._FPDFPageObj_CreateNewPath(start.x, start.y);
  if (!shaft) return [];
  pdfium._FPDFPath_LineTo(shaft, end.x, end.y);
  for (const [name, from, tip] of [
    [endings.head, end, start],
    [endings.tail, start, end],
  ] as const) {
    const wings = isArrowEnding(name) ? arrowWings(from, tip, width) : null;
    if (!wings || typeof pdfium._FPDFPath_MoveTo !== "function") continue;
    pdfium._FPDFPath_MoveTo(shaft, wings[0].x, wings[0].y);
    pdfium._FPDFPath_LineTo(shaft, tip.x, tip.y);
    pdfium._FPDFPath_LineTo(shaft, wings[1].x, wings[1].y);
    if (name === "ClosedArrow") pdfium._FPDFPath_Close?.(shaft);
  }
  pdfium._FPDFPageObj_SetStrokeColor?.(shaft, color.r, color.g, color.b, color.a);
  pdfium._FPDFPageObj_SetStrokeWidth?.(shaft, width);
  pdfium._FPDFPath_SetDrawMode(shaft, 0, 1);
  return [shaft];
}

function appendScallopedEdge(
  pdfium: AppearancePdfiumModule,
  path: number,
  from: { x: number; y: number },
  to: { x: number; y: number },
  outward: { nx: number; ny: number },
  arcSize: number,
): void {
  const edgeLen = Math.hypot(to.x - from.x, to.y - from.y);
  const segments = Math.max(1, Math.round(edgeLen / Math.max(8, arcSize)));
  const useBezier = typeof pdfium._FPDFPath_BezierTo === "function";
  const bump = Math.min(edgeLen / segments, arcSize) * 0.55;
  for (let i = 0; i < segments; i++) {
    const t0 = i / segments;
    const t1 = (i + 1) / segments;
    const sx = from.x + (to.x - from.x) * t0;
    const sy = from.y + (to.y - from.y) * t0;
    const ex = from.x + (to.x - from.x) * t1;
    const ey = from.y + (to.y - from.y) * t1;
    if (useBezier) {
      const c1x = sx + (ex - sx) * 0.25 + outward.nx * bump;
      const c1y = sy + (ey - sy) * 0.25 + outward.ny * bump;
      const c2x = sx + (ex - sx) * 0.75 + outward.nx * bump;
      const c2y = sy + (ey - sy) * 0.75 + outward.ny * bump;
      pdfium._FPDFPath_BezierTo?.(path, c1x, c1y, c2x, c2y, ex, ey);
    } else {
      const mx = (sx + ex) / 2 + outward.nx * bump * 0.7;
      const my = (sy + ey) / 2 + outward.ny * bump * 0.7;
      pdfium._FPDFPath_LineTo?.(path, mx, my);
      pdfium._FPDFPath_LineTo?.(path, ex, ey);
    }
  }
}

/** Builds a scalloped cloud border path around `box` using Bezier arcs when supported. */
export function buildCloudRectObjects(
  pdfium: AppearancePdfiumModule,
  box: PdfBox,
  color: Annotation["color"],
  strokeWidth: number,
): number[] {
  if (
    typeof pdfium._FPDFPageObj_CreateNewPath !== "function" ||
    typeof pdfium._FPDFPath_LineTo !== "function"
  ) {
    return [];
  }
  const path = pdfium._FPDFPageObj_CreateNewPath(box.left, box.bottom);
  if (!path) return [];
  const arcSize = Math.max(10, Math.min(24, strokeWidth * 8 + 8));
  appendScallopedEdge(
    pdfium,
    path,
    { x: box.left, y: box.bottom },
    { x: box.right, y: box.bottom },
    { nx: 0, ny: -1 },
    arcSize,
  );
  appendScallopedEdge(
    pdfium,
    path,
    { x: box.right, y: box.bottom },
    { x: box.right, y: box.top },
    { nx: 1, ny: 0 },
    arcSize,
  );
  appendScallopedEdge(
    pdfium,
    path,
    { x: box.right, y: box.top },
    { x: box.left, y: box.top },
    { nx: 0, ny: 1 },
    arcSize,
  );
  appendScallopedEdge(
    pdfium,
    path,
    { x: box.left, y: box.top },
    { x: box.left, y: box.bottom },
    { nx: -1, ny: 0 },
    arcSize,
  );
  pdfium._FPDFPath_Close?.(path);
  pdfium._FPDFPageObj_SetStrokeColor?.(path, color.r, color.g, color.b, color.a);
  pdfium._FPDFPageObj_SetStrokeWidth?.(path, Math.max(0.5, strokeWidth));
  pdfium._FPDFPath_SetDrawMode(path, 0, 1);
  return [path];
}

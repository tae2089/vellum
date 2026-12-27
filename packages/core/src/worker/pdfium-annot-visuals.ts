import type { Annotation } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import type { PageInfo } from "../types.js";
import {
  type AppearancePdfiumModule,
  createImageObjFromRgba,
  type DecodedRasterImage,
  isNonAsciiText,
} from "./pdfium-annot-appearance.js";
import type { PdfBox } from "./pdfium-redaction.js";
import { MAX_STAMP_IMAGE_PIXELS } from "./stamp-image-budget.js";
import { withWasmBuffers } from "./wasm-memory.js";

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
export interface VisualAnnotPdfiumModule extends AppearancePdfiumModule {
  _FPDFPageObj_NewTextObj?: (doc: number, fontPtr: number, fontSize: number) => number;
  _FPDFText_SetText?: (textObj: number, textPtr: number) => number;
  _FPDFPageObj_Transform?: (
    obj: number,
    a: number,
    b: number,
    c: number,
    d: number,
    e: number,
    f: number,
  ) => void;
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

export function createAnnotTextObject(
  pdfium: VisualAnnotPdfiumModule,
  docHandle: number,
  font: string,
  fontSize: number,
  text: string,
): number {
  return withWasmBuffers(pdfium, ({ utf8, utf16 }) => {
    if (
      !docHandle ||
      !text.trim() ||
      typeof pdfium._FPDFPageObj_NewTextObj !== "function" ||
      typeof pdfium._FPDFText_SetText !== "function"
    )
      return 0;
    const fontPtr = utf8(font, "annot font");
    const textPtr = utf16(text, "annot utf16");
    const textObj = pdfium._FPDFPageObj_NewTextObj(docHandle, fontPtr, fontSize);
    if (!textObj) return 0;
    try {
      if (!pdfium._FPDFText_SetText(textObj, textPtr)) {
        throw new VellumError("PAGE_OPERATION_FAILED", "Failed to set PDF annotation text.");
      }
      return textObj;
    } catch (error) {
      pdfium._FPDFPageObj_Destroy(textObj);
      throw error;
    }
  });
}

function strokePolyline(
  pdfium: VisualAnnotPdfiumModule,
  points: { x: number; y: number }[],
  color: Annotation["color"],
  strokeWidth: number,
): number {
  if (
    points.length < 2 ||
    typeof pdfium._FPDFPageObj_CreateNewPath !== "function" ||
    typeof pdfium._FPDFPath_LineTo !== "function"
  ) {
    return 0;
  }
  const path = pdfium._FPDFPageObj_CreateNewPath(points[0].x, points[0].y);
  if (!path) return 0;
  for (let i = 1; i < points.length; i++) pdfium._FPDFPath_LineTo(path, points[i].x, points[i].y);
  pdfium._FPDFPageObj_SetStrokeColor?.(path, color.r, color.g, color.b, color.a);
  pdfium._FPDFPageObj_SetStrokeWidth?.(path, Math.max(0.5, strokeWidth));
  pdfium._FPDFPath_SetDrawMode(path, 0, 1);
  return path;
}

/**
 * Renders a compact sticky-note icon anchored at the note's top-left corner so
 * flattening never paints full note body text across underlying page content (#558).
 */
export function buildNoteIconObjects(
  pdfium: VisualAnnotPdfiumModule,
  box: PdfBox,
  color: Annotation["color"],
): number[] {
  const size = 18;
  const fold = 5;
  const x0 = box.left;
  const y1 = box.top;
  const x1 = x0 + size;
  const y0 = Math.max(0, y1 - size);
  const objs: number[] = [];

  const outline = strokePolyline(
    pdfium,
    [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 - fold },
      { x: x1 - fold, y: y1 },
      { x: x0, y: y1 },
      { x: x0, y: y0 },
    ],
    color,
    1.2,
  );
  if (outline) objs.push(outline);

  const dogEar = strokePolyline(
    pdfium,
    [
      { x: x1 - fold, y: y1 },
      { x: x1 - fold, y: y1 - fold },
      { x: x1, y: y1 - fold },
    ],
    color,
    1,
  );
  if (dogEar) objs.push(dogEar);

  const line1 = strokePolyline(
    pdfium,
    [
      { x: x0 + 3.5, y: y0 + 10 },
      { x: x1 - 5.5, y: y0 + 10 },
    ],
    color,
    0.9,
  );
  const line2 = strokePolyline(
    pdfium,
    [
      { x: x0 + 3.5, y: y0 + 5.5 },
      { x: x1 - 3.5, y: y0 + 5.5 },
    ],
    color,
    0.9,
  );
  if (line1) objs.push(line1);
  if (line2) objs.push(line2);
  return objs;
}

/**
 * Builds the stroked leader line connecting a callout's anchor -> knee -> nearest text box edge (#558).
 */
export function buildCalloutLeaderObjects(
  pdfium: VisualAnnotPdfiumModule,
  box: PdfBox,
  anchor: { x: number; y: number },
  knee: { x: number; y: number },
  color: Annotation["color"],
): number[] {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  let attach: { x: number; y: number };
  if (knee.x < box.left) {
    attach = { x: box.left, y: clamp(knee.y, box.bottom, box.top) };
  } else if (knee.x > box.right) {
    attach = { x: box.right, y: clamp(knee.y, box.bottom, box.top) };
  } else if (knee.y > box.top) {
    attach = { x: clamp(knee.x, box.left, box.right), y: box.top };
  } else {
    attach = { x: clamp(knee.x, box.left, box.right), y: box.bottom };
  }
  const path = strokePolyline(pdfium, [anchor, knee, attach], color, 1.2);
  return path ? [path] : [];
}

function rasterizeRotatedWatermark(
  text: string,
  color: Annotation["color"],
  alpha: number,
  rotationDeg: number,
  fontSizePt: number,
  spanPt: number,
): DecodedRasterImage | null {
  if (typeof OffscreenCanvas === "undefined") return null;
  const dim = Math.min(1024, Math.max(128, Math.round(spanPt * 2)));
  if (dim * dim > MAX_STAMP_IMAGE_PIXELS) {
    throw new VellumError(
      "PDF_DATA_LIMIT_EXCEEDED",
      `Watermark raster dimensions (${dim}x${dim}) exceed pixel limit.`,
    );
  }
  let canvas: OffscreenCanvas | null = new OffscreenCanvas(dim, dim);
  try {
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.clearRect(0, 0, dim, dim);
    ctx.translate(dim / 2, dim / 2);
    ctx.rotate((rotationDeg * Math.PI) / 180);
    ctx.font = `700 ${Math.round(fontSizePt * 2)}px "Noto Sans KR", "Apple SD Gothic Neo", sans-serif`;
    ctx.fillStyle = `rgba(${color.r}, ${color.g}, ${color.b}, ${(alpha / 255).toFixed(3)})`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, 0, 0);
    const img = ctx.getImageData(0, 0, dim, dim);
    const rgba = new Uint8ClampedArray(img.data.length);
    rgba.set(img.data);
    ctx.clearRect(0, 0, dim, dim);
    return { width: dim, height: dim, rgba };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    canvas = null;
  }
}

/**
 * Keep editable watermark appearances separate from the page-space transform
 * used by appendFlattenedWatermark when writing permanent page objects.
 */
export function buildWatermarkObjects(
  pdfium: VisualAnnotPdfiumModule,
  docHandle: number,
  pageInfo: PageInfo,
  annotation: Annotation,
): number[] {
  const { kind, color } = annotation;
  if (kind.type !== "watermark" || !kind.text.trim()) return [];
  const minDim = Math.min(pageInfo.width, pageInfo.height);
  const fontSize = Math.max(24, Math.min(72, Math.round(minDim * 0.08)));
  const alpha = Math.round(color.a * Math.max(0.1, Math.min(1, kind.opacity)));
  const cx = pageInfo.width / 2;
  const cy = pageInfo.height / 2;

  if (isNonAsciiText(kind.text)) {
    const span = Math.max(120, minDim * 0.9);
    const raster = rasterizeRotatedWatermark(
      kind.text,
      color,
      alpha,
      kind.rotationDeg,
      fontSize,
      span,
    );
    if (!raster) return [];
    const half = span / 2;
    const obj = createImageObjFromRgba(
      pdfium,
      docHandle,
      { left: cx - half, bottom: cy - half, right: cx + half, top: cy + half },
      raster,
    );
    return obj ? [obj] : [];
  }

  const textObj = createAnnotTextObject(pdfium, docHandle, "Helvetica-Bold", fontSize, kind.text);
  if (!textObj) return [];
  pdfium._FPDFPageObj_SetFillColor(textObj, color.r, color.g, color.b, alpha);
  const rad = (-kind.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const halfW = (kind.text.length * fontSize * 0.56) / 2;
  const halfH = (fontSize * 0.72) / 2;
  const tx = cx - (cos * halfW - sin * halfH);
  const ty = cy - (sin * halfW + cos * halfH);
  pdfium._FPDFPageObj_Transform?.(textObj, cos, sin, -sin, cos, tx, ty);
  return [textObj];
}

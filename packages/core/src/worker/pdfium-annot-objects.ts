import type { Annotation, AnnotationPoint, AnnotationRect } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import type { PageInfo } from "../types.js";
import {
  type AppearancePdfiumModule,
  buildArrowObjects,
  buildCloudRectObjects,
  createImageObjFromRgba,
  type DecodedRasterImage,
  isNonAsciiText,
  resolveStrokeWidthPt,
} from "./pdfium-annot-appearance.js";
import { normalizedPointToPdf, normalizedRectToPdfBox } from "./pdfium-coords.js";
import type { PdfBox } from "./pdfium-redaction.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { allocUtf8Checked, checkedMalloc } from "./wasm-memory.js";

const FPDF_FILLMODE_WINDING = 2;

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
export interface ExtendedAnnotPdfiumModule extends AppearancePdfiumModule {
  _FPDFAnnot_AppendAttachmentPoints?: (annot: number, quadPointsPtr: number) => number;
  _FPDFAnnot_AppendObject?: (annot: number, pageObj: number) => number;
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

export function allocUtf16(pdfium: PdfiumModule, value: string): number {
  const ptr = checkedMalloc(pdfium, (value.length + 1) * 2, "annot utf16");
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    pdfium.HEAPU8[ptr + i * 2] = code & 0xff;
    pdfium.HEAPU8[ptr + i * 2 + 1] = (code >> 8) & 0xff;
  }
  pdfium.HEAPU8[ptr + value.length * 2] = 0;
  pdfium.HEAPU8[ptr + value.length * 2 + 1] = 0;
  return ptr;
}

export function toPdfBox(
  pdfium: PdfiumModule,
  page: number,
  rect: AnnotationRect,
  pageInfo: PageInfo,
): PdfBox {
  return normalizedRectToPdfBox(pdfium, page, rect, pageInfo);
}

export function toPdfPoint(
  pdfium: PdfiumModule,
  page: number,
  pt: AnnotationPoint,
  pageInfo: PageInfo,
): { x: number; y: number } {
  return normalizedPointToPdf(pdfium, page, pt, pageInfo);
}

export function getAnnotationContents(a: Annotation): string | null {
  const k = a.kind;
  if (k.type === "note") return k.contents;
  if (k.type === "freeText" || k.type === "callout" || k.type === "watermark") return k.text;
  if (k.type === "stamp") return k.label;
  return k.type === "signature" ? (a.author ?? "Signature") : null;
}

function createFilledRectObj(
  pdfium: PdfiumModule,
  box: PdfBox,
  color: Annotation["color"],
  alpha: number,
): number {
  const obj = pdfium._FPDFPageObj_CreateNewRect(
    box.left,
    box.bottom,
    Math.max(0.5, box.right - box.left),
    Math.max(0.5, box.top - box.bottom),
  );
  if (!obj) return 0;
  pdfium._FPDFPageObj_SetFillColor(obj, color.r, color.g, color.b, alpha);
  pdfium._FPDFPath_SetDrawMode(obj, FPDF_FILLMODE_WINDING, 0);
  return obj;
}

function createStrokedPathObj(
  pdfium: ExtendedAnnotPdfiumModule,
  points: { x: number; y: number }[],
  color: Annotation["color"],
  strokeWidth: number,
  closed: boolean,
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
  if (closed && typeof pdfium._FPDFPath_Close === "function") pdfium._FPDFPath_Close(path);
  pdfium._FPDFPageObj_SetStrokeColor?.(path, color.r, color.g, color.b, color.a);
  pdfium._FPDFPageObj_SetStrokeWidth?.(path, Math.max(0.5, strokeWidth));
  pdfium._FPDFPath_SetDrawMode(path, 0, 1);
  return path;
}

function createStrokedRectObj(
  pdfium: ExtendedAnnotPdfiumModule,
  box: PdfBox,
  color: Annotation["color"],
  strokeWidth: number,
): number {
  return createStrokedPathObj(
    pdfium,
    [
      { x: box.left, y: box.bottom },
      { x: box.right, y: box.bottom },
      { x: box.right, y: box.top },
      { x: box.left, y: box.top },
    ],
    color,
    strokeWidth,
    true,
  );
}

function createTextPageObj(
  pdfium: ExtendedAnnotPdfiumModule,
  docHandle: number,
  box: PdfBox,
  text: string,
  color: Annotation["color"],
  fontSize: number,
  alpha: number,
): number {
  if (
    !docHandle ||
    !text.trim() ||
    typeof pdfium._FPDFPageObj_NewTextObj !== "function" ||
    typeof pdfium._FPDFText_SetText !== "function"
  ) {
    return 0;
  }
  const fontPtr = allocUtf8Checked(pdfium, "Helvetica", "annot font");
  const textPtr = allocUtf16(pdfium, text);
  try {
    const safeSize = Math.max(6, Math.min(72, fontSize));
    const textObj = pdfium._FPDFPageObj_NewTextObj(docHandle, fontPtr, safeSize);
    if (!textObj) return 0;
    pdfium._FPDFText_SetText(textObj, textPtr);
    pdfium._FPDFPageObj_SetFillColor(textObj, color.r, color.g, color.b, alpha);
    const x = box.left + 2;
    const y = Math.max(box.bottom + 2, box.top - safeSize - 2);
    pdfium._FPDFPageObj_Transform?.(textObj, 1, 0, 0, 1, x, y);
    return textObj;
  } finally {
    pdfium._free(fontPtr);
    pdfium._free(textPtr);
  }
}

function createMarkupPageObjects(
  pdfium: PdfiumModule,
  page: number,
  pageInfo: PageInfo,
  annotation: Annotation,
): number[] {
  const { kind, color } = annotation;
  if (kind.type !== "highlight" && kind.type !== "underline" && kind.type !== "strikeOut") {
    return [];
  }
  const quads = kind.quads.length > 0 ? kind.quads : [annotation.rect];
  const objs: number[] = [];
  for (const q of quads) {
    const box = toPdfBox(pdfium, page, q, pageInfo);
    const height = Math.max(1, box.top - box.bottom);
    const lineH = Math.max(1.5, height * 0.12);
    const targetBox =
      kind.type === "highlight"
        ? box
        : kind.type === "underline"
          ? { ...box, top: box.bottom + lineH }
          : { ...box, bottom: box.bottom + height * 0.45, top: box.bottom + height * 0.45 + lineH };
    const alpha = kind.type === "highlight" ? Math.min(color.a, 128) : color.a;
    const obj = createFilledRectObj(pdfium, targetBox, color, alpha);
    if (obj) objs.push(obj);
  }
  return objs;
}

function createInkPageObjects(
  pdfium: ExtendedAnnotPdfiumModule,
  page: number,
  pageInfo: PageInfo,
  annotation: Annotation,
): number[] {
  if (annotation.kind.type !== "ink") return [];
  const objs: number[] = [];
  for (const stroke of annotation.kind.strokes) {
    const pts = stroke.map((pt) => toPdfPoint(pdfium, page, pt, pageInfo));
    const path = createStrokedPathObj(
      pdfium,
      pts,
      annotation.color,
      resolveStrokeWidthPt(annotation.kind.strokeWidth, pageInfo.width),
      false,
    );
    if (path) objs.push(path);
  }
  return objs;
}

function createRectangleObjects(
  pdfium: ExtendedAnnotPdfiumModule,
  box: PdfBox,
  color: Annotation["color"],
  strokeWidth: number,
  fill: Annotation["color"] | null,
): number[] {
  const objs: number[] = [];
  if (fill) {
    const fillObj = createFilledRectObj(pdfium, box, fill, fill.a);
    if (fillObj) objs.push(fillObj);
  }
  const border = createStrokedRectObj(pdfium, box, color, strokeWidth);
  if (border) objs.push(border);
  return objs;
}

function createShapeAnnotationObjects(
  pdfium: ExtendedAnnotPdfiumModule,
  page: number,
  pageInfo: PageInfo,
  annotation: Annotation,
  box: PdfBox,
): number[] | null {
  const { kind, color } = annotation;
  if (kind.type === "ink") return createInkPageObjects(pdfium, page, pageInfo, annotation);
  if (kind.type === "arrow") {
    return buildArrowObjects(
      pdfium,
      toPdfPoint(pdfium, page, kind.start, pageInfo),
      toPdfPoint(pdfium, page, kind.end, pageInfo),
      color,
      resolveStrokeWidthPt(kind.strokeWidth, pageInfo.width),
    );
  }
  if (kind.type === "polygon" && kind.vertices.length >= 2) {
    const pts = kind.vertices.map((pt) => toPdfPoint(pdfium, page, pt, pageInfo));
    const path = createStrokedPathObj(
      pdfium,
      pts,
      color,
      resolveStrokeWidthPt(kind.strokeWidth, pageInfo.width),
      true,
    );
    return path ? [path] : [];
  }
  if (kind.type === "rectangle") {
    return createRectangleObjects(
      pdfium,
      box,
      color,
      resolveStrokeWidthPt(kind.strokeWidth, pageInfo.width),
      kind.fill,
    );
  }
  if (kind.type === "cloud") {
    return buildCloudRectObjects(
      pdfium,
      box,
      color,
      resolveStrokeWidthPt(kind.strokeWidth, pageInfo.width),
    );
  }
  return kind.type === "redact" ? [] : null;
}

function appendTextLabelObject(
  pdfium: ExtendedAnnotPdfiumModule,
  docHandle: number,
  box: PdfBox,
  annotation: Annotation,
  label: string,
  objs: number[],
): void {
  const { kind, color } = annotation;
  const fontSize = kind.type === "freeText" ? kind.fontSize : kind.type === "watermark" ? 24 : 11;
  const alpha =
    kind.type === "watermark" ? Math.round(color.a * Math.max(0.1, kind.opacity)) : color.a;
  if (isNonAsciiText(label)) {
    const raster = rasterizeUnicodeAnnotText(label, box, color, fontSize, alpha);
    if (!raster) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Cannot flatten non-ASCII annotation text without a Unicode rasterizer: "${label.slice(0, 24)}"`,
      );
    }
    const imgObj = createImageObjFromRgba(pdfium, docHandle, box, raster);
    if (imgObj) objs.push(imgObj);
    return;
  }
  const textObj = createTextPageObj(pdfium, docHandle, box, label, color, fontSize, alpha);
  if (textObj) objs.push(textObj);
}

function createTextAnnotationObjects(
  pdfium: ExtendedAnnotPdfiumModule,
  docHandle: number,
  box: PdfBox,
  annotation: Annotation,
  decodedImages?: ReadonlyMap<string, DecodedRasterImage>,
): number[] {
  // Never paint an opaque filled box that hides underlying page content (#291).
  const { kind, color } = annotation;
  const imageUrl =
    kind.type === "signature" || kind.type === "stamp" ? (kind.imageDataUrl ?? null) : null;
  const decoded = imageUrl ? decodedImages?.get(imageUrl) : undefined;
  if (decoded) {
    const imgObj = createImageObjFromRgba(pdfium, docHandle, box, decoded);
    if (imgObj) return [imgObj];
  }
  const objs: number[] = [];
  if (kind.type !== "watermark") {
    const border = createStrokedRectObj(pdfium, box, color, 1);
    if (border) objs.push(border);
  }
  const label = getAnnotationContents(annotation);
  if (label) appendTextLabelObject(pdfium, docHandle, box, annotation, label, objs);
  return objs;
}

function rasterizeUnicodeAnnotText(
  label: string,
  box: PdfBox,
  color: Annotation["color"],
  fontSize: number,
  alpha: number,
): DecodedRasterImage | null {
  if (typeof OffscreenCanvas === "undefined") return null;
  const wPt = Math.max(16, Math.round(box.right - box.left));
  const hPt = Math.max(16, Math.round(box.top - box.bottom));
  const width = Math.min(2048, wPt * 2);
  const height = Math.min(2048, hPt * 2);
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.clearRect(0, 0, width, height);
  const safeSize = Math.max(6, Math.min(72, fontSize)) * 2;
  ctx.font = `600 ${safeSize}px "Noto Sans KR", "Apple SD Gothic Neo", sans-serif`;
  ctx.fillStyle = `rgba(${color.r}, ${color.g}, ${color.b}, ${(alpha / 255).toFixed(3)})`;
  ctx.textBaseline = "top";
  ctx.fillText(label, 4, 4, Math.max(8, width - 8));
  const img = ctx.getImageData(0, 0, width, height);
  return { width, height, rgba: new Uint8ClampedArray(img.data) };
}

export function createAnnotationPageObjects(
  pdfium: ExtendedAnnotPdfiumModule,
  docHandle: number,
  page: number,
  pageInfo: PageInfo,
  annotation: Annotation,
  decodedImages?: ReadonlyMap<string, DecodedRasterImage>,
): number[] {
  const markup = createMarkupPageObjects(pdfium, page, pageInfo, annotation);
  if (markup.length > 0) return markup;
  const box = toPdfBox(pdfium, page, annotation.rect, pageInfo);
  return (
    createShapeAnnotationObjects(pdfium, page, pageInfo, annotation, box) ??
    createTextAnnotationObjects(pdfium, docHandle, box, annotation, decodedImages)
  );
}

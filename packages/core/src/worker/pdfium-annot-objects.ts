import { resolveLineEndings } from "../annotation-line-endings.js";
import type { Annotation, AnnotationPoint, AnnotationRect } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import type { PageInfo } from "../types.js";
import { shapeNote } from "./annotation-shape-note.js";
import {
  buildArrowObjects,
  buildCloudRectObjects,
  createImageObjFromRgba,
  type DecodedRasterImage,
  isNonAsciiText,
  resolveStrokeWidthPt,
} from "./pdfium-annot-appearance.js";
import { buildUpright } from "./pdfium-annot-upright.js";
import {
  buildCalloutLeaderObjects,
  buildNoteIconObjects,
  buildWatermarkObjects,
  createAnnotTextObject,
  type VisualAnnotPdfiumModule,
} from "./pdfium-annot-visuals.js";
import { normalizedPointToPdf, normalizedRectToPdfBox } from "./pdfium-coords.js";
import { appendFlattenedText } from "./pdfium-flatten-text.js";
import { appendFlattenedWatermark } from "./pdfium-flatten-watermark.js";
import { appendInkDot, hasInkDot, roundInkPath } from "./pdfium-ink.js";
import { collectPageObjects } from "./pdfium-page-objects.js";
import type { PdfBox } from "./pdfium-redaction.js";
import { appendFlattenedStamp } from "./pdfium-stamp.js";
import type { PdfiumModule } from "./pdfium-types.js";

const FPDF_FILLMODE_WINDING = 2;

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
export interface ExtendedAnnotPdfiumModule extends VisualAnnotPdfiumModule {
  _FPDFAnnot_AppendAttachmentPoints?: (annot: number, quadPointsPtr: number) => number;
  _FPDFAnnot_AppendObject?: (annot: number, pageObj: number) => number;
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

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
  return k.type === "signature" ? (a.author ?? "Signature") : shapeNote(a);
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

export function createStrokedPathObj(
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

export function createStrokedRectObj(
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
  const safeSize = Math.max(6, Math.min(72, fontSize));
  const textObj = createAnnotTextObject(pdfium, docHandle, "Helvetica", safeSize, text);
  if (!textObj) return 0;
  pdfium._FPDFPageObj_SetFillColor(textObj, color.r, color.g, color.b, alpha);
  const x = box.left + 2;
  const y = Math.max(box.bottom + 2, box.top - safeSize - 2);
  pdfium._FPDFPageObj_Transform?.(textObj, 1, 0, 0, 1, x, y);
  return textObj;
}

// PDFium takes ownership only when the caller attaches these objects to a page or annotation.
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
  return collectPageObjects(pdfium, (objs) => {
    for (const q of quads) {
      const box = toPdfBox(pdfium, page, q, pageInfo);
      const height = Math.max(1, box.top - box.bottom);
      const lineH = Math.max(1.5, height * 0.12);
      const targetBox =
        kind.type === "highlight"
          ? box
          : kind.type === "underline"
            ? { ...box, top: box.bottom + lineH }
            : {
                ...box,
                bottom: box.bottom + height * 0.45,
                top: box.bottom + height * 0.45 + lineH,
              };
      const alpha = kind.type === "highlight" ? Math.min(color.a, 128) : color.a;
      const obj = createFilledRectObj(pdfium, targetBox, color, alpha);
      if (obj) objs.push(obj);
    }
  });
}

function createInkPageObjects(
  pdfium: ExtendedAnnotPdfiumModule,
  page: number,
  pageInfo: PageInfo,
  annotation: Annotation,
): number[] {
  const { kind } = annotation;
  if (kind.type !== "ink") return [];
  return collectPageObjects(pdfium, (objs) => {
    const width = resolveStrokeWidthPt(kind.strokeWidth, pageInfo.width);
    const hasDot = hasInkDot(annotation);
    for (const stroke of kind.strokes) {
      const pts = stroke.map((pt) => toPdfPoint(pdfium, page, pt, pageInfo));
      if (pts.length === 1) {
        appendInkDot(pdfium, objs, pts[0], width, annotation.color);
        continue;
      }
      const path = createStrokedPathObj(pdfium, pts, annotation.color, width, false);
      if (path) {
        objs.push(path);
        if (hasDot) roundInkPath(pdfium, path);
      }
    }
  });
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
      resolveLineEndings(kind),
    );
  }
  if (kind.type === "polygon" && kind.vertices.length >= 2) {
    const pts = kind.vertices.map((pt) => toPdfPoint(pdfium, page, pt, pageInfo));
    const path = createStrokedPathObj(
      pdfium,
      pts,
      color,
      resolveStrokeWidthPt(kind.strokeWidth, pageInfo.width),
      kind.closed !== false,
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
  page: number,
  pageInfo: PageInfo,
  box: PdfBox,
  annotation: Annotation,
  decodedImages?: ReadonlyMap<string, DecodedRasterImage>,
): number[] {
  // Never paint an opaque filled box that hides underlying page content (#291).
  const { kind, color } = annotation;
  if (kind.type === "watermark") {
    return buildWatermarkObjects(pdfium, docHandle, pageInfo, annotation);
  }
  if (kind.type === "note") {
    return buildNoteIconObjects(pdfium, box, color);
  }
  const imageUrl =
    kind.type === "signature" || kind.type === "stamp" ? (kind.imageDataUrl ?? null) : null;
  const decoded = imageUrl ? decodedImages?.get(imageUrl) : undefined;
  if (decoded) {
    const imgObj = createImageObjFromRgba(pdfium, docHandle, box, decoded);
    if (imgObj) return [imgObj];
  }
  return collectPageObjects(pdfium, (objs) => {
    if (kind.type === "callout") {
      objs.push(
        ...buildCalloutLeaderObjects(
          pdfium,
          box,
          toPdfPoint(pdfium, page, kind.anchor, pageInfo),
          toPdfPoint(pdfium, page, kind.knee, pageInfo),
          color,
        ),
      );
    }
    const border = createStrokedRectObj(pdfium, box, color, 1);
    if (border) objs.push(border);
    const label = getAnnotationContents(annotation);
    if (label) appendTextLabelObject(pdfium, docHandle, box, annotation, label, objs);
  });
}

import { rasterizeUnicodeAnnotText } from "./pdfium-annot-text-raster.js";

export { rasterizeUnicodeAnnotText };

export function createAnnotationPageObjects(
  pdfium: ExtendedAnnotPdfiumModule,
  docHandle: number,
  page: number,
  pageInfo: PageInfo,
  annotation: Annotation,
  decodedImages?: ReadonlyMap<string, DecodedRasterImage>,
  target: "page" | "annotation" = "page",
): number[] {
  // Replies never render directly on page content when flattened (#558).
  if (annotation.inReplyTo) return [];
  const { kind } = annotation;
  if (target === "page" && kind.type === "watermark") {
    return collectPageObjects(pdfium, (objects) =>
      appendFlattenedWatermark(pdfium, docHandle, page, pageInfo, annotation, objects),
    );
  }
  if (target === "page" && kind.type === "freeText") {
    return collectPageObjects(pdfium, (objects) => {
      const box = toPdfBox(pdfium, page, annotation.rect, pageInfo);
      const border = createStrokedRectObj(pdfium, box, annotation.color, 1);
      if (border) objects.push(border);
      appendFlattenedText(pdfium, docHandle, page, pageInfo, annotation, objects);
    });
  }
  // A saved stamp looks like a flattened one, and like the stamp on screen. Its annotation's
  // rectangle is widened to hold the tilted corners (#3556, #3754).
  if (
    kind.type === "stamp" &&
    !kind.imageDataUrl &&
    kind.label.trim() &&
    !isNonAsciiText(kind.label)
  ) {
    return collectPageObjects(pdfium, (objects) =>
      appendFlattenedStamp(pdfium, docHandle, page, pageInfo, annotation, objects),
    );
  }
  const markup = createMarkupPageObjects(pdfium, page, pageInfo, annotation);
  if (markup.length > 0) return markup;
  const box = toPdfBox(pdfium, page, annotation.rect, pageInfo);
  const labelled = (into: PdfBox) =>
    createTextAnnotationObjects(pdfium, docHandle, page, pageInfo, into, annotation, decodedImages);
  // A stamp reads the way the page is shown, also on a turned page. A signature keeps to the
  // page's own direction, as the viewer draws it (#2376).
  if (kind.type === "stamp")
    return buildUpright(pdfium, page, pageInfo, annotation.rect, box, labelled);
  return createShapeAnnotationObjects(pdfium, page, pageInfo, annotation, box) ?? labelled(box);
}

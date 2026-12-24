import type { Annotation, AnnotationPoint, AnnotationRect } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import type { PageInfo, SaveDocumentOptions } from "../types.js";
import { savePdfDocument } from "./pdfium-page-ops.js";
import { denormalizeToPdfRect, type PdfBox } from "./pdfium-redaction.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { checkedMalloc } from "./wasm-memory.js";

const FLAT_NORMALDISPLAY = 0;
const FPDFANNOT_COLORTYPE_COLOR = 0;
const FPDF_FILLMODE_WINDING = 2;
const utf8Encoder = new TextEncoder();

const SUBTYPE_MAP: Partial<Record<Annotation["kind"]["type"], number>> = {
  note: 1,
  freeText: 3,
  callout: 3,
  arrow: 4,
  rectangle: 5,
  cloud: 5,
  polygon: 7,
  highlight: 9,
  underline: 10,
  strikeOut: 12,
  stamp: 13,
  watermark: 13,
  signature: 13,
  ink: 15,
};

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
interface ExtendedPdfiumModule extends PdfiumModule {
  _FPDFAnnot_AppendAttachmentPoints?: (annot: number, quadPointsPtr: number) => number;
  _FPDFAnnot_AppendObject?: (annot: number, pageObj: number) => number;
  _FPDFPageObj_CreateNewPath?: (x: number, y: number) => number;
  _FPDFPath_LineTo?: (path: number, x: number, y: number) => number;
  _FPDFPath_Close?: (path: number) => number;
  _FPDFPageObj_SetStrokeColor?: (obj: number, r: number, g: number, b: number, a: number) => number;
  _FPDFPageObj_SetStrokeWidth?: (obj: number, width: number) => number;
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

function toPdfBox(rect: AnnotationRect, pageInfo: PageInfo): PdfBox {
  return denormalizeToPdfRect(rect, pageInfo.width, pageInfo.height);
}

function allocBytes(pdfium: PdfiumModule, bytes: Uint8Array): number {
  const ptr = checkedMalloc(pdfium, bytes.byteLength + 1, "annot bytes");
  pdfium.HEAPU8.set(bytes, ptr);
  pdfium.HEAPU8[ptr + bytes.byteLength] = 0;
  return ptr;
}

function allocUtf16(pdfium: PdfiumModule, value: string): number {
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

function toPdfPoint(pt: AnnotationPoint, pageInfo: PageInfo): { x: number; y: number } {
  return { x: pt.x * pageInfo.width, y: pageInfo.height - pt.y * pageInfo.height };
}

function mapSubtype(kindType: Annotation["kind"]["type"]): number {
  const subtype = SUBTYPE_MAP[kindType];
  if (subtype === undefined) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Unsupported annotation type for PDF export: ${kindType}`,
      { details: { kindType } },
    );
  }
  return subtype;
}

function getAnnotationContents(a: Annotation): string | null {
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
  pdfium: ExtendedPdfiumModule,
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
  pdfium._FPDFPageObj_SetStrokeWidth?.(path, Math.max(1, strokeWidth));
  pdfium._FPDFPath_SetDrawMode(path, 0, 1);
  return path;
}

function createMarkupPageObjects(
  pdfium: PdfiumModule,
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
    const box = toPdfBox(q, pageInfo);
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
  pdfium: ExtendedPdfiumModule,
  pageInfo: PageInfo,
  annotation: Annotation,
  box: PdfBox,
): number[] {
  if (annotation.kind.type !== "ink") return [];
  const objs: number[] = [];
  for (const stroke of annotation.kind.strokes) {
    const pts = stroke.map((pt) => toPdfPoint(pt, pageInfo));
    const path = createStrokedPathObj(
      pdfium,
      pts,
      annotation.color,
      annotation.kind.strokeWidth,
      false,
    );
    if (path) {
      objs.push(path);
    } else if (pts.length >= 2) {
      const fallback = createFilledRectObj(pdfium, box, annotation.color, annotation.color.a);
      if (fallback) objs.push(fallback);
      break;
    }
  }
  return objs;
}

function createAnnotationPageObjects(
  pdfium: ExtendedPdfiumModule,
  pageInfo: PageInfo,
  annotation: Annotation,
): number[] {
  const markup = createMarkupPageObjects(pdfium, pageInfo, annotation);
  if (markup.length > 0) return markup;

  const { kind, color } = annotation;
  const box = toPdfBox(annotation.rect, pageInfo);
  if (kind.type === "ink") return createInkPageObjects(pdfium, pageInfo, annotation, box);
  if (kind.type === "arrow") {
    const pts = [toPdfPoint(kind.start, pageInfo), toPdfPoint(kind.end, pageInfo)];
    const path = createStrokedPathObj(pdfium, pts, color, kind.strokeWidth, false);
    if (path) return [path];
  }
  if (kind.type === "polygon" && kind.vertices.length >= 2) {
    const pts = kind.vertices.map((pt) => toPdfPoint(pt, pageInfo));
    const path = createStrokedPathObj(pdfium, pts, color, kind.strokeWidth, true);
    if (path) return [path];
  }
  const alpha =
    kind.type === "watermark" ? Math.round(color.a * kind.opacity) : Math.min(color.a, 180);
  const rectObj = createFilledRectObj(pdfium, box, color, alpha);
  return rectObj ? [rectObj] : [];
}

function appendQuadPoints(
  pdfium: ExtendedPdfiumModule,
  annot: number,
  pageInfo: PageInfo,
  quads: AnnotationRect[],
): void {
  if (typeof pdfium._FPDFAnnot_AppendAttachmentPoints !== "function") return;
  const quadPtr = checkedMalloc(pdfium, 32, "annot quad points");
  try {
    const base = quadPtr >> 2;
    for (const q of quads) {
      const box = toPdfBox(q, pageInfo);
      pdfium.HEAPF32.set(
        [box.left, box.top, box.right, box.top, box.left, box.bottom, box.right, box.bottom],
        base,
      );
      pdfium._FPDFAnnot_AppendAttachmentPoints(annot, quadPtr);
    }
  } finally {
    pdfium._free(quadPtr);
  }
}

function writeInkStrokes(
  pdfium: PdfiumModule,
  annot: number,
  pageInfo: PageInfo,
  strokes: AnnotationPoint[][],
): void {
  for (const stroke of strokes) {
    if (stroke.length < 2) continue;
    const ptsPtr = checkedMalloc(pdfium, stroke.length * 8, "ink stroke points");
    try {
      const pBase = ptsPtr >> 2;
      for (let i = 0; i < stroke.length; i++) {
        const pt = toPdfPoint(stroke[i], pageInfo);
        pdfium.HEAPF32[pBase + i * 2] = pt.x;
        pdfium.HEAPF32[pBase + i * 2 + 1] = pt.y;
      }
      pdfium._FPDFAnnot_AddInkStroke(annot, ptsPtr, stroke.length);
    } finally {
      pdfium._free(ptsPtr);
    }
  }
}

function writeAnnotationOnPage(
  pdfium: ExtendedPdfiumModule,
  page: number,
  pageInfo: PageInfo,
  annotation: Annotation,
): void {
  const annot = pdfium._FPDFPage_CreateAnnot(page, mapSubtype(annotation.kind.type));
  if (!annot) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Failed to create PDF annotation (${annotation.kind.type}) on page ${pageInfo.pageIndex + 1}.`,
    );
  }

  const rectPtr = checkedMalloc(pdfium, 16, "annot rect");
  try {
    const box = toPdfBox(annotation.rect, pageInfo);
    pdfium.HEAPF32.set([box.left, box.top, box.right, box.bottom], rectPtr >> 2);
    pdfium._FPDFAnnot_SetRect(annot, rectPtr);
    pdfium._FPDFAnnot_SetColor(
      annot,
      FPDFANNOT_COLORTYPE_COLOR,
      annotation.color.r,
      annotation.color.g,
      annotation.color.b,
      annotation.color.a,
    );

    const contents = getAnnotationContents(annotation);
    if (contents !== null) {
      const keyPtr = allocBytes(pdfium, utf8Encoder.encode("Contents"));
      const valPtr = allocUtf16(pdfium, contents);
      try {
        pdfium._FPDFAnnot_SetStringValue(annot, keyPtr, valPtr);
      } finally {
        pdfium._free(keyPtr);
        pdfium._free(valPtr);
      }
    } else if (
      annotation.kind.type === "highlight" ||
      annotation.kind.type === "underline" ||
      annotation.kind.type === "strikeOut"
    ) {
      appendQuadPoints(
        pdfium,
        annot,
        pageInfo,
        annotation.kind.quads.length > 0 ? annotation.kind.quads : [annotation.rect],
      );
    } else if (annotation.kind.type === "ink") {
      writeInkStrokes(pdfium, annot, pageInfo, annotation.kind.strokes);
    }

    if (typeof pdfium._FPDFAnnot_AppendObject === "function") {
      for (const obj of createAnnotationPageObjects(pdfium, pageInfo, annotation)) {
        pdfium._FPDFAnnot_AppendObject(annot, obj);
      }
    }
  } finally {
    pdfium._free(rectPtr);
    pdfium._FPDFPage_CloseAnnot(annot);
  }
}

function applyPageExport(
  pdfium: ExtendedPdfiumModule,
  tempDoc: number,
  pageInfo: PageInfo,
  pageAnnots: Annotation[],
  flatten: boolean,
): void {
  if (pageAnnots.length === 0 && !flatten) return;
  const page = pdfium._FPDF_LoadPage(tempDoc, pageInfo.pageIndex);
  if (!page) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Failed to load page ${pageInfo.pageIndex + 1} for annotation export.`,
    );
  }
  try {
    if (flatten) {
      pdfium._FPDFPage_Flatten(page, FLAT_NORMALDISPLAY);
      for (const annot of pageAnnots) {
        mapSubtype(annot.kind.type);
        for (const obj of createAnnotationPageObjects(pdfium, pageInfo, annot)) {
          pdfium._FPDFPage_InsertObject(page, obj);
        }
      }
    } else {
      for (const annot of pageAnnots) writeAnnotationOnPage(pdfium, page, pageInfo, annot);
    }
    if (!pdfium._FPDFPage_GenerateContent(page)) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Failed to commit page ${pageInfo.pageIndex + 1} during annotation export.`,
      );
    }
  } finally {
    pdfium._FPDF_ClosePage(page);
  }
}

export function bakeAnnotationsAndSave(
  pdfium: PdfiumModule,
  docHandle: number,
  pages: PageInfo[],
  annotations: Annotation[],
  options?: SaveDocumentOptions,
): ArrayBuffer {
  if (!options?.includeAnnotations && !options?.flatten) {
    return savePdfDocument(pdfium, docHandle);
  }

  const baseBytes = new Uint8Array(savePdfDocument(pdfium, docHandle));
  const bufPtr = checkedMalloc(pdfium, baseBytes.byteLength, "temp export PDF");
  let tempDoc = 0;
  try {
    pdfium.HEAPU8.set(baseBytes, bufPtr);
    tempDoc = pdfium._FPDF_LoadMemDocument(bufPtr, baseBytes.byteLength, 0);
    if (!tempDoc) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        "Failed to create temporary PDF document for annotation export.",
      );
    }
    for (const pageInfo of pages) {
      const pageAnnots = options.includeAnnotations
        ? annotations.filter((a) => a.pageIndex === pageInfo.pageIndex)
        : [];
      applyPageExport(pdfium, tempDoc, pageInfo, pageAnnots, Boolean(options.flatten));
    }
    return savePdfDocument(pdfium, tempDoc);
  } finally {
    if (tempDoc) pdfium._FPDF_CloseDocument(tempDoc);
    pdfium._free(bufPtr);
  }
}

import type { Annotation } from "../annotation-types.js";
import type { PageInfo, SaveDocumentOptions } from "../types.js";
import { savePdfDocument } from "./pdfium-page-ops.js";
import type { PdfiumModule } from "./pdfium-types.js";

const FPDF_ANNOT_TEXT = 1;
const FPDF_ANNOT_FREETEXT = 3;
const FPDF_ANNOT_SQUARE = 5;
const FPDF_ANNOT_HIGHLIGHT = 9;
const FPDF_ANNOT_UNDERLINE = 10;
const FPDF_ANNOT_STRIKEOUT = 12;
const FPDF_ANNOT_INK = 15;
const FLAT_NORMALDISPLAY = 0;
const FPDFANNOT_COLORTYPE_COLOR = 0;

const utf8Encoder = new TextEncoder();

function allocUtf8(pdfium: PdfiumModule, value: string): number {
  const bytes = utf8Encoder.encode(value);
  const ptr = pdfium._malloc(bytes.byteLength + 1);
  pdfium.HEAPU8.set(bytes, ptr);
  pdfium.HEAPU8[ptr + bytes.byteLength] = 0;
  return ptr;
}

function allocUtf16(pdfium: PdfiumModule, value: string): number {
  const ptr = pdfium._malloc((value.length + 1) * 2);
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    pdfium.HEAPU8[ptr + i * 2] = code & 0xff;
    pdfium.HEAPU8[ptr + i * 2 + 1] = (code >> 8) & 0xff;
  }
  pdfium.HEAPU8[ptr + value.length * 2] = 0;
  pdfium.HEAPU8[ptr + value.length * 2 + 1] = 0;
  return ptr;
}

function mapSubtype(kindType: Annotation["kind"]["type"]): number | null {
  switch (kindType) {
    case "highlight":
      return FPDF_ANNOT_HIGHLIGHT;
    case "underline":
      return FPDF_ANNOT_UNDERLINE;
    case "strikeOut":
      return FPDF_ANNOT_STRIKEOUT;
    case "rectangle":
      return FPDF_ANNOT_SQUARE;
    case "freeText":
      return FPDF_ANNOT_FREETEXT;
    case "note":
      return FPDF_ANNOT_TEXT;
    case "ink":
      return FPDF_ANNOT_INK;
    default:
      return null;
  }
}

function writeAnnotationOnPage(
  pdfium: PdfiumModule,
  page: number,
  pageInfo: PageInfo,
  annotation: Annotation,
): void {
  const subtype = mapSubtype(annotation.kind.type);
  if (subtype === null) return;

  const annot = pdfium._FPDFPage_CreateAnnot(page, subtype);
  if (!annot) return;

  const rectPtr = pdfium._malloc(16);
  try {
    const left = annotation.rect.x * pageInfo.width;
    const right = (annotation.rect.x + annotation.rect.width) * pageInfo.width;
    const top = pageInfo.height - annotation.rect.y * pageInfo.height;
    const bottom = pageInfo.height - (annotation.rect.y + annotation.rect.height) * pageInfo.height;

    const base = rectPtr >> 2;
    pdfium.HEAPF32[base] = left;
    pdfium.HEAPF32[base + 1] = top;
    pdfium.HEAPF32[base + 2] = right;
    pdfium.HEAPF32[base + 3] = bottom;
    pdfium._FPDFAnnot_SetRect(annot, rectPtr);
    pdfium._FPDFAnnot_SetColor(
      annot,
      FPDFANNOT_COLORTYPE_COLOR,
      annotation.color.r,
      annotation.color.g,
      annotation.color.b,
      annotation.color.a,
    );

    if (annotation.kind.type === "note" || annotation.kind.type === "freeText") {
      const text =
        annotation.kind.type === "note" ? annotation.kind.contents : annotation.kind.text;
      const keyPtr = allocUtf8(pdfium, "Contents");
      const valPtr = allocUtf16(pdfium, text);
      try {
        pdfium._FPDFAnnot_SetStringValue(annot, keyPtr, valPtr);
      } finally {
        pdfium._free(keyPtr);
        pdfium._free(valPtr);
      }
    } else if (annotation.kind.type === "ink") {
      for (const stroke of annotation.kind.strokes) {
        if (stroke.length < 2) continue;
        const ptsPtr = pdfium._malloc(stroke.length * 8);
        try {
          const pBase = ptsPtr >> 2;
          for (let i = 0; i < stroke.length; i++) {
            pdfium.HEAPF32[pBase + i * 2] = stroke[i].x * pageInfo.width;
            pdfium.HEAPF32[pBase + i * 2 + 1] = pageInfo.height - stroke[i].y * pageInfo.height;
          }
          pdfium._FPDFAnnot_AddInkStroke(annot, ptsPtr, stroke.length);
        } finally {
          pdfium._free(ptsPtr);
        }
      }
    }
  } finally {
    pdfium._free(rectPtr);
    pdfium._FPDFPage_CloseAnnot(annot);
  }
}

function groupByPage(annotations: Annotation[], include: boolean): Map<number, Annotation[]> {
  const byPage = new Map<number, Annotation[]>();
  if (!include) return byPage;
  for (const annot of annotations) {
    const list = byPage.get(annot.pageIndex) ?? [];
    list.push(annot);
    byPage.set(annot.pageIndex, list);
  }
  return byPage;
}

function applyPageExport(
  pdfium: PdfiumModule,
  tempDoc: number,
  pageInfo: PageInfo,
  pageAnnots: Annotation[],
  flatten: boolean,
): void {
  if (pageAnnots.length === 0 && !flatten) return;
  const page = pdfium._FPDF_LoadPage(tempDoc, pageInfo.pageIndex);
  if (!page) return;
  try {
    for (const annot of pageAnnots) writeAnnotationOnPage(pdfium, page, pageInfo, annot);
    if (flatten) pdfium._FPDFPage_Flatten(page, FLAT_NORMALDISPLAY);
    pdfium._FPDFPage_GenerateContent(page);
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

  const tempDoc = pdfium._FPDF_CreateNewDocument();
  if (!tempDoc) return savePdfDocument(pdfium, docHandle);

  try {
    pdfium._FPDF_ImportPages(tempDoc, docHandle, 0, 0);
    const byPage = groupByPage(annotations, Boolean(options.includeAnnotations));
    const flatten = Boolean(options.flatten);
    for (const pageInfo of pages) {
      applyPageExport(pdfium, tempDoc, pageInfo, byPage.get(pageInfo.pageIndex) ?? [], flatten);
    }
    return savePdfDocument(pdfium, tempDoc);
  } finally {
    pdfium._FPDF_CloseDocument(tempDoc);
  }
}

import type { Annotation, AnnotationPoint, AnnotationRect } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import type { PageInfo, SaveDocumentOptions } from "../types.js";
import type { DecodedRasterImage } from "./pdfium-annot-appearance.js";
import { linkReplyAnnotationsInPdf, writeAnnotationMetadata } from "./pdfium-annot-metadata.js";
import {
  allocUtf16,
  createAnnotationPageObjects,
  type ExtendedAnnotPdfiumModule,
  getAnnotationContents,
  toPdfBox,
  toPdfPoint,
} from "./pdfium-annot-objects.js";
import { savePdfDocument } from "./pdfium-page-ops.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { allocUtf8Checked, checkedMalloc } from "./wasm-memory.js";

const FLAT_NORMALDISPLAY = 0;
const FPDFANNOT_COLORTYPE_COLOR = 0;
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

function allocBytes(pdfium: PdfiumModule, bytes: Uint8Array): number {
  const ptr = checkedMalloc(pdfium, bytes.byteLength + 1, "annot bytes");
  pdfium.HEAPU8.set(bytes, ptr);
  pdfium.HEAPU8[ptr + bytes.byteLength] = 0;
  return ptr;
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

function appendQuadPoints(
  pdfium: ExtendedAnnotPdfiumModule,
  page: number,
  annot: number,
  pageInfo: PageInfo,
  quads: AnnotationRect[],
): void {
  if (typeof pdfium._FPDFAnnot_AppendAttachmentPoints !== "function") return;
  const quadPtr = checkedMalloc(pdfium, 32, "annot quad points");
  try {
    const base = quadPtr >> 2;
    for (const q of quads) {
      const box = toPdfBox(pdfium, page, q, pageInfo);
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
  page: number,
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
        const pt = toPdfPoint(pdfium, page, stroke[i], pageInfo);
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
  pdfium: ExtendedAnnotPdfiumModule,
  docHandle: number,
  page: number,
  pageInfo: PageInfo,
  annotation: Annotation,
  decodedImages?: ReadonlyMap<string, DecodedRasterImage>,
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
    const box = toPdfBox(pdfium, page, annotation.rect, pageInfo);
    pdfium.HEAPF32.set([box.left, box.top, box.right, box.bottom], rectPtr >> 2);
    pdfium._FPDFAnnot_SetRect(annot, rectPtr);
    if (annotation.kind.type === "freeText") {
      // FreeText `/C` paints an opaque background box in PDFium; use `/DA` for colored text on transparent bg (#395).
      const r = (annotation.color.r / 255).toFixed(3);
      const g = (annotation.color.g / 255).toFixed(3);
      const b = (annotation.color.b / 255).toFixed(3);
      const da = `/Helv ${Math.max(6, Math.min(72, annotation.kind.fontSize))} Tf ${r} ${g} ${b} rg`;
      const daKeyPtr = allocBytes(pdfium, utf8Encoder.encode("DA"));
      const daValPtr = allocUtf16(pdfium, da);
      try {
        pdfium._FPDFAnnot_SetStringValue(annot, daKeyPtr, daValPtr);
      } finally {
        pdfium._free(daKeyPtr);
        pdfium._free(daValPtr);
      }
    } else {
      pdfium._FPDFAnnot_SetColor(
        annot,
        FPDFANNOT_COLORTYPE_COLOR,
        annotation.color.r,
        annotation.color.g,
        annotation.color.b,
        annotation.color.a,
      );
    }

    const contents = getAnnotationContents(annotation);
    writeAnnotationMetadata(pdfium, annot, annotation);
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
        page,
        annot,
        pageInfo,
        annotation.kind.quads.length > 0 ? annotation.kind.quads : [annotation.rect],
      );
    } else if (annotation.kind.type === "ink") {
      writeInkStrokes(pdfium, page, annot, pageInfo, annotation.kind.strokes);
    }

    if (typeof pdfium._FPDFAnnot_AppendObject === "function") {
      for (const obj of createAnnotationPageObjects(
        pdfium,
        docHandle,
        page,
        pageInfo,
        annotation,
        decodedImages,
      )) {
        pdfium._FPDFAnnot_AppendObject(annot, obj);
      }
    }
  } finally {
    pdfium._free(rectPtr);
    pdfium._FPDFPage_CloseAnnot(annot);
  }
}

function applyPageExport(
  pdfium: ExtendedAnnotPdfiumModule,
  tempDoc: number,
  pageInfo: PageInfo,
  pageAnnots: Annotation[],
  flatten: boolean,
  decodedImages?: ReadonlyMap<string, DecodedRasterImage>,
): void {
  // Skip unapplied redaction annotations so they neither crash export nor look applied (#293).
  const exportableAnnots = pageAnnots.filter((a) => a.kind.type !== "redact");
  if (exportableAnnots.length === 0 && !flatten) return;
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
      for (const annot of exportableAnnots) {
        mapSubtype(annot.kind.type);
        for (const obj of createAnnotationPageObjects(
          pdfium,
          tempDoc,
          page,
          pageInfo,
          annot,
          decodedImages,
        )) {
          pdfium._FPDFPage_InsertObject(page, obj);
        }
      }
    } else {
      for (const annot of exportableAnnots) {
        writeAnnotationOnPage(pdfium, tempDoc, page, pageInfo, annot, decodedImages);
      }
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
  password?: string,
  decodedImages?: ReadonlyMap<string, DecodedRasterImage>,
): ArrayBuffer {
  if (!options?.includeAnnotations && !options?.flatten) {
    return savePdfDocument(pdfium, docHandle);
  }

  const baseBytes = new Uint8Array(savePdfDocument(pdfium, docHandle));
  const bufPtr = checkedMalloc(pdfium, baseBytes.byteLength, "temp export PDF");
  let passPtr = 0;
  let tempDoc = 0;
  try {
    pdfium.HEAPU8.set(baseBytes, bufPtr);
    if (password) {
      passPtr = allocUtf8Checked(pdfium, password, "temp export PDF password");
    }
    tempDoc = pdfium._FPDF_LoadMemDocument(bufPtr, baseBytes.byteLength, passPtr);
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
      applyPageExport(
        pdfium,
        tempDoc,
        pageInfo,
        pageAnnots,
        Boolean(options.flatten),
        decodedImages,
      );
    }
    const saved = savePdfDocument(pdfium, tempDoc);
    if (!options.flatten && options.includeAnnotations && annotations.some((a) => a.inReplyTo)) {
      const linked = linkReplyAnnotationsInPdf(new Uint8Array(saved), annotations);
      return linked.buffer.slice(
        linked.byteOffset,
        linked.byteOffset + linked.byteLength,
      ) as ArrayBuffer;
    }
    return saved;
  } finally {
    if (tempDoc) pdfium._FPDF_CloseDocument(tempDoc);
    if (passPtr) pdfium._free(passPtr);
    pdfium._free(bufPtr);
  }
}

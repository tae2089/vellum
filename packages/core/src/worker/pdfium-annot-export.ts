import { resolveStrokeWidthPt } from "../annotation-stroke.js";
import type { Annotation, AnnotationRect } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import { checkedSaveOptions } from "../save-options.js";
import type { PageInfo, SaveDocumentBufferResult, SaveDocumentOptions } from "../types.js";
import type { DecodedRasterImage } from "./pdfium-annot-appearance.js";
import type { ImportedPdfAnnotationTracker } from "./pdfium-annot-import.js";
import { setAnnotString, writeAnnotationMetadata } from "./pdfium-annot-metadata.js";
import {
  type ExtendedAnnotPdfiumModule,
  getAnnotationContents,
  toPdfBox,
  toPdfPoint,
} from "./pdfium-annot-objects.js";
import { finalizeSavedReplyLinks } from "./pdfium-annot-reply-save.js";
import { removeTrackedAnnotationsFromPage } from "./pdfium-annot-sync.js";
import {
  clearRedrawnTextAppearances,
  drawFlattenFields,
  readFlattenFields,
  reloadFlattenedPage,
} from "./pdfium-flatten-fields.js";
import { hasInkDot, inkBounds, inkError } from "./pdfium-ink.js";
import { savePdfDocument } from "./pdfium-page-ops.js";
import type { PdfiumModule } from "./pdfium-types.js";
import {
  appendTrackedAppearance,
  createTrackedAnnotationObjects,
  finalizeExportWithImageReport,
  type ImageFallbackContext,
  indexPreDecodeFallbacks,
} from "./stamp-export-tracker.js";
import { setLastSaveImageFallbackWarning } from "./stamp-image-budget.js";
import { checkedMalloc, withWasmBuffers } from "./wasm-memory.js";
import { saveUnbakedPdf } from "./workspace-appearance.js";

const FPDFANNOT_COLORTYPE_COLOR = 0;
const FPDFANNOT_COLORTYPE_INTERIOR_COLOR = 1;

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
  pdfium: ExtendedAnnotPdfiumModule,
  page: number,
  annot: number,
  pageInfo: PageInfo,
  annotation: Annotation,
): void {
  if (annotation.kind.type !== "ink") return;
  if (hasInkDot(annotation)) {
    const width = resolveStrokeWidthPt(annotation.kind.strokeWidth, pageInfo.width);
    if (
      !pdfium._FPDFAnnot_AppendObject ||
      (pdfium._FPDFAnnot_SetBorder && !pdfium._FPDFAnnot_SetBorder(annot, 0, 0, width))
    )
      throw inkError();
  }
  for (const stroke of annotation.kind.strokes) {
    if (!stroke.length) continue;
    const ptsPtr = checkedMalloc(pdfium, stroke.length * 8, "ink stroke points");
    try {
      const pBase = ptsPtr >> 2;
      for (let i = 0; i < stroke.length; i++) {
        const pt = toPdfPoint(pdfium, page, stroke[i], pageInfo);
        pdfium.HEAPF32[pBase + i * 2] = pt.x;
        pdfium.HEAPF32[pBase + i * 2 + 1] = pt.y;
      }
      if (pdfium._FPDFAnnot_AddInkStroke(annot, ptsPtr, stroke.length) < 0) throw inkError();
    } finally {
      pdfium._free(ptsPtr);
    }
  }
}

function writeShapeStyle(
  pdfium: ExtendedAnnotPdfiumModule,
  annot: number,
  annotation: Annotation,
  pageWidth: number,
): void {
  const k = annotation.kind;
  if (k.type === "rectangle" && k.fill) {
    // Write /IC before /C because PDFium shares /CA opacity between both color entries.
    pdfium._FPDFAnnot_SetColor(
      annot,
      FPDFANNOT_COLORTYPE_INTERIOR_COLOR,
      k.fill.r,
      k.fill.g,
      k.fill.b,
      k.fill.a,
    );
  }
  if (
    typeof pdfium._FPDFAnnot_SetBorder === "function" &&
    (k.type === "rectangle" || k.type === "cloud" || k.type === "arrow" || k.type === "polygon")
  ) {
    pdfium._FPDFAnnot_SetBorder(annot, 0, 0, resolveStrokeWidthPt(k.strokeWidth, pageWidth));
  }
}

function writeAnnotationOnPage(
  pdfium: ExtendedAnnotPdfiumModule,
  docHandle: number,
  page: number,
  pageInfo: PageInfo,
  annotation: Annotation,
  decodedImages?: ReadonlyMap<string, DecodedRasterImage>,
  fallbackOut?: ImageFallbackContext,
): void {
  const annot = pdfium._FPDFPage_CreateAnnot(page, mapSubtype(annotation.kind.type));
  if (!annot) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Failed to create PDF annotation (${annotation.kind.type}) on page ${pageInfo.pageIndex + 1}.`,
    );
  }

  try {
    withWasmBuffers(pdfium, ({ malloc }) => {
      const rectPtr = malloc(16, "annot rect");
      const bounds = toPdfBox(pdfium, page, annotation.rect, pageInfo);
      const box = inkBounds(pdfium, page, pageInfo, annotation, bounds);
      pdfium.HEAPF32.set([box.left, box.top, box.right, box.bottom], rectPtr >> 2);
      if (!pdfium._FPDFAnnot_SetRect(annot, rectPtr) && hasInkDot(annotation)) throw inkError();
    });
    if (annotation.kind.type === "freeText") {
      // FreeText `/C` paints an opaque background box in PDFium; use `/DA` for colored text on transparent bg (#395).
      const r = (annotation.color.r / 255).toFixed(3);
      const g = (annotation.color.g / 255).toFixed(3);
      const b = (annotation.color.b / 255).toFixed(3);
      const da = `/Helv ${Math.max(6, Math.min(72, annotation.kind.fontSize))} Tf ${r} ${g} ${b} rg`;
      setAnnotString(pdfium, annot, "DA", da);
    } else {
      writeShapeStyle(pdfium, annot, annotation, pageInfo.width);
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
      setAnnotString(pdfium, annot, "Contents", contents);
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
      writeInkStrokes(pdfium, page, annot, pageInfo, annotation);
    }

    appendTrackedAppearance(
      pdfium,
      docHandle,
      page,
      annot,
      pageInfo,
      annotation,
      decodedImages,
      fallbackOut,
    );
  } finally {
    pdfium._FPDFPage_CloseAnnot(annot);
  }
}

function hasReplacedOnPage(
  tracker: ImportedPdfAnnotationTracker | null | undefined,
  pageIndex: number,
): boolean {
  if (!tracker || tracker.entries.size === 0) return false;
  if (tracker.pagesChanged) return true;
  for (const entry of tracker.entries.values()) {
    if (entry.pageIndex === pageIndex) return true;
  }
  return false;
}

function requireExportPage(page: number) {
  if (!page) throw new VellumError("PAGE_OPERATION_FAILED", "Cannot load export page.");
}
function applyPageExport(
  pdfium: ExtendedAnnotPdfiumModule,
  tempDoc: number,
  pageInfo: PageInfo,
  pageAnnots: Annotation[],
  baseBytes: Uint8Array,
  flatten: boolean,
  decodedImages?: ReadonlyMap<string, DecodedRasterImage>,
  replacedAnnotations?: ImportedPdfAnnotationTracker | null,
  fallbackOut?: ImageFallbackContext,
): void {
  // Skip unapplied redaction annotations so they neither crash export nor look applied (#293).
  const exportableAnnots = pageAnnots.filter((a) => a.kind.type !== "redact");
  const shouldRemoveReplaced = hasReplacedOnPage(replacedAnnotations, pageInfo.pageIndex);
  if (exportableAnnots.length === 0 && !flatten && !shouldRemoveReplaced) return;
  const fields = flatten ? readFlattenFields(pdfium, tempDoc, pageInfo, baseBytes) : [];
  let page = pdfium._FPDF_LoadPage(tempDoc, pageInfo.pageIndex);
  requireExportPage(page);
  try {
    clearRedrawnTextAppearances(pdfium, page, fields);
    const removed = shouldRemoveReplaced
      ? removeTrackedAnnotationsFromPage(pdfium, page, pageInfo.pageIndex, replacedAnnotations)
      : 0;
    if (exportableAnnots.length === 0 && !flatten && removed === 0) return;
    if (flatten) {
      page = reloadFlattenedPage(pdfium, tempDoc, page, pageInfo.pageIndex);
      requireExportPage(page);
      drawFlattenFields(pdfium, tempDoc, page, pageInfo, fields);
      for (const annot of exportableAnnots) {
        mapSubtype(annot.kind.type);
        for (const obj of createTrackedAnnotationObjects(
          pdfium,
          tempDoc,
          page,
          pageInfo,
          annot,
          decodedImages,
          "page",
          fallbackOut,
        )) {
          pdfium._FPDFPage_InsertObject(page, obj);
        }
      }
    } else {
      for (const annot of exportableAnnots) {
        writeAnnotationOnPage(pdfium, tempDoc, page, pageInfo, annot, decodedImages, fallbackOut);
      }
    }
    if (!pdfium._FPDFPage_GenerateContent(page)) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Failed to commit page ${pageInfo.pageIndex + 1} during annotation export.`,
      );
    }
  } finally {
    if (page) pdfium._FPDF_ClosePage(page);
  }
}

export function bakeAnnotationsAndSaveWithReport(
  pdfium: PdfiumModule,
  docHandle: number,
  pages: PageInfo[],
  annotations: Annotation[],
  requested?: SaveDocumentOptions,
  password?: string,
  decodedImages?: ReadonlyMap<string, DecodedRasterImage>,
  replacedAnnotations?: ImportedPdfAnnotationTracker | null,
): SaveDocumentBufferResult {
  const options = checkedSaveOptions(requested);
  if (!options?.includeAnnotations && !options?.flatten) {
    setLastSaveImageFallbackWarning(null);
    const workspace = options?.workspaceBaseline ? replacedAnnotations : null;
    const pdfBytes = saveUnbakedPdf(pdfium, docHandle, password, workspace);
    return { pdfBytes, imageFallbackWarning: null, deduplicatedImageCount: 0 };
  }
  const fallbackOut: ImageFallbackContext = {
    entries: [],
    preDecode: indexPreDecodeFallbacks(decodedImages),
  };
  const baseBytes = new Uint8Array(savePdfDocument(pdfium, docHandle));
  const rawSaved = withWasmBuffers(pdfium, ({ bytes, utf8 }) => {
    const bufPtr = bytes(baseBytes, "temp export PDF");
    const passPtr = password ? utf8(password, "temp export PDF password") : 0;
    const tempDoc = pdfium._FPDF_LoadMemDocument(bufPtr, baseBytes.byteLength, passPtr);
    if (!tempDoc) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        "Failed to create temporary PDF document for annotation export.",
      );
    }
    try {
      for (const pageInfo of pages) {
        const pageAnnots = options.includeAnnotations
          ? annotations.filter((a) => a.pageIndex === pageInfo.pageIndex)
          : [];
        applyPageExport(
          pdfium,
          tempDoc,
          pageInfo,
          pageAnnots,
          baseBytes,
          Boolean(options.flatten),
          decodedImages,
          replacedAnnotations,
          fallbackOut,
        );
      }
      const saved = savePdfDocument(pdfium, tempDoc);
      if (!options.flatten && options.includeAnnotations && annotations.some((a) => a.inReplyTo)) {
        return finalizeSavedReplyLinks(
          pdfium,
          tempDoc,
          new Uint8Array(saved),
          annotations,
          options,
          password,
        );
      }
      return saved;
    } finally {
      pdfium._FPDF_CloseDocument(tempDoc);
    }
  });
  return finalizeExportWithImageReport(
    rawSaved,
    annotations,
    options,
    decodedImages,
    fallbackOut.entries,
  );
}

export function bakeAnnotationsAndSave(
  pdfium: PdfiumModule,
  docHandle: number,
  pages: PageInfo[],
  annotations: Annotation[],
  requested?: SaveDocumentOptions,
  password?: string,
  decodedImages?: ReadonlyMap<string, DecodedRasterImage>,
  replacedAnnotations?: ImportedPdfAnnotationTracker | null,
): ArrayBuffer {
  return bakeAnnotationsAndSaveWithReport(
    pdfium,
    docHandle,
    pages,
    annotations,
    requested,
    password,
    decodedImages,
    replacedAnnotations,
  ).pdfBytes;
}

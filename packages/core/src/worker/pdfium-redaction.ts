import type { AnnotationRect, RedactionRegion, RedactionResult } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import type { PageInfo, Rotation } from "../types.js";
import { redactPageAnnotations } from "./pdfium-redaction-annot.js";
import { extractTextInBoxes } from "./pdfium-redaction-metadata.js";
import { redactPageObjects } from "./pdfium-redaction-page.js";
import {
  createWorkBudget,
  type PageTextWorkBudget,
  pageUsesType3Font,
  redactType3PageViaRaster,
} from "./pdfium-redaction-partial.js";
import {
  countUnredactedChars,
  padDegenerateBox,
  pageObjectsUseType3Font,
} from "./pdfium-redaction-type3.js";
import {
  assertNoTextRemainsInBoxes,
  canVerifySavedBytes,
  countUnredactedGraphics,
  type SavedPageRedactionExpectation,
  verifySavedRedaction,
} from "./pdfium-redaction-verify.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { checkedMalloc } from "./wasm-memory.js";

const FPDF_FILLMODE_WINDING = 2;
const DEVICE_COORD_SCALE = 10000;

export interface RedactionApplyOptions {
  /** Override maximum deterministic work items for partial text redaction (#1722). */
  maxWorkItems?: number;
  /** Optional shared budget collector to inspect reads, invalidations, and work items (#1722). */
  budget?: PageTextWorkBudget;
  /** Force saved-bytes re-verification even when testing API availability (#1336). */
  verifySaved?: boolean;
  /** Optional password used when re-opening saved encrypted PDF bytes for verification (#1336). */
  password?: string;
}

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
interface ExtendedPdfiumModule extends PdfiumModule {
  _FPDF_DeviceToPage?: (
    page: number,
    startX: number,
    startY: number,
    sizeX: number,
    sizeY: number,
    rotate: number,
    deviceX: number,
    deviceY: number,
    pageXPtr: number,
    pageYPtr: number,
  ) => number;
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

export interface PdfBox {
  left: number;
  bottom: number;
  right: number;
  top: number;
}

function mapNormalizedPoint(
  nx: number,
  ny: number,
  rotation: Rotation,
  crop: PdfBox,
): { x: number; y: number } {
  const cw = crop.right - crop.left;
  const ch = crop.top - crop.bottom;
  switch (rotation) {
    case 90:
      return { x: crop.left + ny * cw, y: crop.bottom + nx * ch };
    case 180:
      return { x: crop.left + (1 - nx) * cw, y: crop.bottom + ny * ch };
    case 270:
      return { x: crop.left + (1 - ny) * cw, y: crop.bottom + (1 - nx) * ch };
    default:
      return { x: crop.left + nx * cw, y: crop.bottom + (1 - ny) * ch };
  }
}

export function denormalizeToPdfRect(
  rect: AnnotationRect,
  pageWidth: number,
  pageHeight: number,
  rotation: Rotation = 0,
  cropBox?: PdfBox,
): PdfBox {
  const crop = cropBox ?? {
    left: 0,
    bottom: 0,
    right: rotation === 90 || rotation === 270 ? pageHeight : pageWidth,
    top: rotation === 90 || rotation === 270 ? pageWidth : pageHeight,
  };
  const p1 = mapNormalizedPoint(rect.x, rect.y, rotation, crop);
  const p2 = mapNormalizedPoint(rect.x + rect.width, rect.y + rect.height, rotation, crop);
  return {
    left: Math.min(p1.x, p2.x),
    bottom: Math.min(p1.y, p2.y),
    right: Math.max(p1.x, p2.x),
    top: Math.max(p1.y, p2.y),
  };
}

function rectToPdfBoxViaDevice(
  pdfium: ExtendedPdfiumModule,
  page: number,
  rect: AnnotationRect,
  outPtr: number,
): PdfBox | null {
  if (typeof pdfium._FPDF_DeviceToPage !== "function") return null;
  const ok1 = pdfium._FPDF_DeviceToPage(
    page,
    0,
    0,
    DEVICE_COORD_SCALE,
    DEVICE_COORD_SCALE,
    0,
    rect.x * DEVICE_COORD_SCALE,
    rect.y * DEVICE_COORD_SCALE,
    outPtr,
    outPtr + 8,
  );
  if (!ok1) return null;
  const x1 = pdfium.HEAPF64[outPtr >> 3];
  const y1 = pdfium.HEAPF64[(outPtr + 8) >> 3];

  const ok2 = pdfium._FPDF_DeviceToPage(
    page,
    0,
    0,
    DEVICE_COORD_SCALE,
    DEVICE_COORD_SCALE,
    0,
    (rect.x + rect.width) * DEVICE_COORD_SCALE,
    (rect.y + rect.height) * DEVICE_COORD_SCALE,
    outPtr,
    outPtr + 8,
  );
  if (!ok2) return null;
  const x2 = pdfium.HEAPF64[outPtr >> 3];
  const y2 = pdfium.HEAPF64[(outPtr + 8) >> 3];

  return {
    left: Math.min(x1, x2),
    bottom: Math.min(y1, y2),
    right: Math.max(x1, x2),
    top: Math.max(y1, y2),
  };
}

export function pdfBoxesIntersect(a: PdfBox, b: PdfBox): boolean {
  return a.left < b.right && a.right > b.left && a.bottom < b.top && a.top > b.bottom;
}

function groupByPage(regions: RedactionRegion[]): Map<number, AnnotationRect[]> {
  const grouped = new Map<number, AnnotationRect[]>();
  for (const region of regions) {
    const existing = grouped.get(region.pageIndex);
    if (existing) existing.push(region.rect);
    else grouped.set(region.pageIndex, [region.rect]);
  }
  return grouped;
}

function redactSinglePage(
  pdfium: ExtendedPdfiumModule,
  docHandle: number,
  pageInfo: PageInfo,
  rects: AnnotationRect[],
  budget: PageTextWorkBudget,
  redactedFieldNames?: Set<string>,
  useType3Raster = false,
  redactedTokens?: Set<string>,
): {
  removed: number;
  widenedCount: number;
  rasterized: boolean;
  expectation: SavedPageRedactionExpectation;
} {
  const page = pdfium._FPDF_LoadPage(docHandle, pageInfo.pageIndex);
  if (!page) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Failed to load page ${pageInfo.pageIndex + 1} for redaction.`,
      { details: { pageIndex: pageInfo.pageIndex } },
    );
  }

  const boundsPtr = checkedMalloc(pdfium, 16, "redaction bounds");

  try {
    const boxes = rects.map((r) =>
      padDegenerateBox(
        rectToPdfBoxViaDevice(pdfium, page, r, boundsPtr) ??
          denormalizeToPdfRect(r, pageInfo.width, pageInfo.height, pageInfo.rotation),
      ),
    );
    if (redactedTokens) {
      for (const token of extractTextInBoxes(pdfium, page, boxes)) {
        redactedTokens.add(token);
      }
    }
    const effectiveType3 = useType3Raster || pageObjectsUseType3Font(pdfium, page);
    const preUnredacted = effectiveType3 ? 0 : countUnredactedChars(pdfium, page, boxes);
    const preOutsideGraphics = effectiveType3
      ? 0
      : countUnredactedGraphics(pdfium, page, boxes, pageInfo.pageIndex);
    const objRes = effectiveType3
      ? {
          removed: redactType3PageViaRaster(pdfium, docHandle, page, pageInfo, boxes),
          widenedCount: 0,
        }
      : redactPageObjects(pdfium, docHandle, page, boxes, boundsPtr, budget);
    const removedAnnots = redactPageAnnotations(
      pdfium,
      docHandle,
      page,
      boxes,
      boundsPtr,
      redactedFieldNames,
    );

    for (const box of boxes) {
      const maskRect = pdfium._FPDFPageObj_CreateNewRect(
        box.left,
        box.bottom,
        Math.max(1, box.right - box.left),
        Math.max(1, box.top - box.bottom),
      );
      if (!maskRect) continue;
      pdfium._FPDFPageObj_SetFillColor(maskRect, 0, 0, 0, 255);
      pdfium._FPDFPath_SetDrawMode(maskRect, FPDF_FILLMODE_WINDING, 0);
      pdfium._FPDFPage_InsertObject(page, maskRect);
    }

    if (!pdfium._FPDFPage_GenerateContent(page)) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Failed to commit redaction content stream on page ${pageInfo.pageIndex + 1}.`,
        { details: { pageIndex: pageInfo.pageIndex } },
      );
    }
    assertNoTextRemainsInBoxes(pdfium, page, boxes, pageInfo.pageIndex);
    const strictPreservation = !effectiveType3 && objRes.widenedCount === 0;
    if (strictPreservation && preUnredacted > 0) {
      const postUnredacted = countUnredactedChars(pdfium, page, boxes);
      if (postUnredacted < preUnredacted) {
        throw new VellumError(
          "PAGE_OPERATION_FAILED",
          `Redaction removed unexpected text outside masked region on page ${pageInfo.pageIndex + 1} (${postUnredacted}/${preUnredacted} remained).`,
          { details: { pageIndex: pageInfo.pageIndex } },
        );
      }
    }
    return {
      removed: objRes.removed + removedAnnots,
      widenedCount: objRes.widenedCount,
      rasterized: effectiveType3,
      expectation: {
        pageIndex: pageInfo.pageIndex,
        boxes,
        preOutsideChars: preUnredacted,
        preOutsideGraphics,
        strictPreservation,
      },
    };
  } finally {
    pdfium._free(boundsPtr);
    pdfium._FPDF_ClosePage(page);
  }
}

export function applyPdfRedactions(
  pdfium: PdfiumModule,
  docHandle: number,
  pages: PageInfo[],
  regions: RedactionRegion[],
  redactedFieldNames?: Set<string>,
  docBytes?: Uint8Array,
  redactedTokens?: Set<string>,
  options?: RedactionApplyOptions,
): RedactionResult {
  if (regions.length === 0) {
    return { pagesModified: 0, removedObjects: 0, appliedRegions: 0 };
  }

  const budget = options?.budget ?? createWorkBudget(options?.maxWorkItems);
  const grouped = groupByPage(regions);
  let pagesModified = 0;
  let removedObjects = 0;
  let appliedRegions = 0;
  const rasterizedPages: number[] = [];
  const warnings: string[] = [];
  const expectations: SavedPageRedactionExpectation[] = [];

  for (const [pageIndex, rects] of grouped.entries()) {
    const pageInfo = pages[pageIndex];
    if (!pageInfo) {
      throw new VellumError("INVALID_PAGE_INDEX", `Invalid PDF page index: ${pageIndex}`, {
        details: { pageIndex },
      });
    }
    const useType3Raster = pageUsesType3Font(docBytes, pageIndex);
    const res = redactSinglePage(
      pdfium,
      docHandle,
      pageInfo,
      rects,
      budget,
      redactedFieldNames,
      useType3Raster,
      redactedTokens,
    );
    removedObjects += res.removed;
    expectations.push(res.expectation);
    // Type 3 fonts are also found on the loaded page, where the file bytes do not show them (#2538).
    if (res.rasterized) {
      rasterizedPages.push(pageIndex);
      warnings.push(
        `Page ${pageIndex + 1} uses Type 3 fonts and was turned into an image: none of its text can be searched, selected or copied any more.`,
      );
    }
    if (res.widenedCount > 0) {
      warnings.push(
        `Page ${pageIndex + 1} removed ${res.widenedCount} object(s) wholly because partial redaction was unavailable.`,
      );
    }
    pagesModified++;
    appliedRegions += rects.length;
  }

  // Re-verify against saved PDF bytes whenever PDFium save/reopen APIs exist (or explicitly requested) (#1336).
  if (pagesModified > 0 && (options?.verifySaved ?? canVerifySavedBytes(pdfium))) {
    verifySavedRedaction(pdfium, docHandle, expectations, { password: options?.password });
  }

  return {
    pagesModified,
    removedObjects,
    appliedRegions,
    ...(rasterizedPages.length > 0 ? { rasterizedPages } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

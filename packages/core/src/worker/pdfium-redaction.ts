import type { AnnotationRect, RedactionRegion, RedactionResult } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import type { PageInfo } from "../types.js";
import type { PdfiumModule } from "./pdfium-types.js";

const FPDF_FILLMODE_WINDING = 2;

export interface PdfBox {
  left: number;
  bottom: number;
  right: number;
  top: number;
}

export function denormalizeToPdfRect(
  rect: AnnotationRect,
  pageWidth: number,
  pageHeight: number,
): PdfBox {
  const left = rect.x * pageWidth;
  const right = (rect.x + rect.width) * pageWidth;
  const top = (1 - rect.y) * pageHeight;
  const bottom = (1 - (rect.y + rect.height)) * pageHeight;
  return {
    left: Math.min(left, right),
    bottom: Math.min(bottom, top),
    right: Math.max(left, right),
    top: Math.max(bottom, top),
  };
}

export function pdfBoxesIntersect(a: PdfBox, b: PdfBox): boolean {
  return a.left < b.right && a.right > b.left && a.bottom < b.top && a.top > b.bottom;
}

function groupByPage(regions: RedactionRegion[]): Map<number, AnnotationRect[]> {
  const grouped = new Map<number, AnnotationRect[]>();
  for (const region of regions) {
    const existing = grouped.get(region.pageIndex);
    if (existing) {
      existing.push(region.rect);
    } else {
      grouped.set(region.pageIndex, [region.rect]);
    }
  }
  return grouped;
}

function redactSinglePage(
  pdfium: PdfiumModule,
  docHandle: number,
  pageInfo: PageInfo,
  rects: AnnotationRect[],
): number {
  const page = pdfium._FPDF_LoadPage(docHandle, pageInfo.pageIndex);
  if (!page) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Failed to load page ${pageInfo.pageIndex + 1} for redaction.`,
      { details: { pageIndex: pageInfo.pageIndex } },
    );
  }

  const boxes = rects.map((r) => denormalizeToPdfRect(r, pageInfo.width, pageInfo.height));
  const boundsPtr = pdfium._malloc(16);
  let removedObjects = 0;

  try {
    const objCount = pdfium._FPDFPage_CountObjects(page);
    for (let i = objCount - 1; i >= 0; i--) {
      const obj = pdfium._FPDFPage_GetObject(page, i);
      if (!obj) continue;
      const hasBounds = pdfium._FPDFPageObj_GetBounds(
        obj,
        boundsPtr,
        boundsPtr + 4,
        boundsPtr + 8,
        boundsPtr + 12,
      );
      if (!hasBounds) continue;
      const base = boundsPtr >> 2;
      const objBox: PdfBox = {
        left: pdfium.HEAPF32[base],
        bottom: pdfium.HEAPF32[base + 1],
        right: pdfium.HEAPF32[base + 2],
        top: pdfium.HEAPF32[base + 3],
      };
      if (boxes.some((target) => pdfBoxesIntersect(objBox, target))) {
        if (pdfium._FPDFPage_RemoveObject(page, obj)) {
          pdfium._FPDFPageObj_Destroy(obj);
          removedObjects++;
        }
      }
    }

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
    return removedObjects;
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
): RedactionResult {
  if (regions.length === 0) {
    return { pagesModified: 0, removedObjects: 0, appliedRegions: 0 };
  }

  const grouped = groupByPage(regions);
  let pagesModified = 0;
  let removedObjects = 0;
  let appliedRegions = 0;

  for (const [pageIndex, rects] of grouped.entries()) {
    const pageInfo = pages[pageIndex];
    if (!pageInfo) {
      throw new VellumError("INVALID_PAGE_INDEX", `Invalid PDF page index: ${pageIndex}`, {
        details: { pageIndex },
      });
    }
    removedObjects += redactSinglePage(pdfium, docHandle, pageInfo, rects);
    pagesModified++;
    appliedRegions += rects.length;
  }

  return { pagesModified, removedObjects, appliedRegions };
}

import type { AnnotationRect, RedactionRegion, RedactionResult } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import type { PageInfo } from "../types.js";
import type { PdfiumModule } from "./pdfium-types.js";

const FPDF_FILLMODE_WINDING = 2;
const FPDF_PAGEOBJ_FORM = 5;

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

function readObjectBox(pdfium: PdfiumModule, obj: number, boundsPtr: number): PdfBox | null {
  const hasBounds = pdfium._FPDFPageObj_GetBounds(
    obj,
    boundsPtr,
    boundsPtr + 4,
    boundsPtr + 8,
    boundsPtr + 12,
  );
  if (!hasBounds) return null;
  const base = boundsPtr >> 2;
  return {
    left: pdfium.HEAPF32[base],
    bottom: pdfium.HEAPF32[base + 1],
    right: pdfium.HEAPF32[base + 2],
    top: pdfium.HEAPF32[base + 3],
  };
}

function redactFormChildren(
  pdfium: PdfiumModule,
  formObj: number,
  boxes: PdfBox[],
  boundsPtr: number,
): { removed: number; remaining: number } {
  const childCount = pdfium._FPDFFormObj_CountObjects(formObj);
  let removed = 0;
  let remaining = childCount;
  for (let i = childCount - 1; i >= 0; i--) {
    const child = pdfium._FPDFFormObj_GetObject(formObj, i);
    if (!child) continue;
    const childBox = readObjectBox(pdfium, child, boundsPtr);
    if (!childBox || !boxes.some((target) => pdfBoxesIntersect(childBox, target))) continue;
    if (pdfium._FPDFPageObj_GetType(child) === FPDF_PAGEOBJ_FORM) {
      const nested = redactFormChildren(pdfium, child, boxes, boundsPtr);
      removed += nested.removed;
      if (nested.remaining > 0) continue;
    }
    if (pdfium._FPDFFormObj_RemoveObject(formObj, child)) {
      pdfium._FPDFPageObj_Destroy(child);
      removed++;
      remaining--;
    }
  }
  return { removed, remaining };
}

function redactPageObjects(
  pdfium: PdfiumModule,
  page: number,
  boxes: PdfBox[],
  boundsPtr: number,
): number {
  const canInspectType = typeof pdfium._FPDFPageObj_GetType === "function";
  const objCount = pdfium._FPDFPage_CountObjects(page);
  let removedObjects = 0;
  for (let i = objCount - 1; i >= 0; i--) {
    const obj = pdfium._FPDFPage_GetObject(page, i);
    if (!obj) continue;
    const objBox = readObjectBox(pdfium, obj, boundsPtr);
    if (!objBox || !boxes.some((target) => pdfBoxesIntersect(objBox, target))) continue;

    if (canInspectType && pdfium._FPDFPageObj_GetType(obj) === FPDF_PAGEOBJ_FORM) {
      const childCount = pdfium._FPDFFormObj_CountObjects(obj);
      if (childCount > 0) {
        const res = redactFormChildren(pdfium, obj, boxes, boundsPtr);
        removedObjects += res.removed;
        if (res.remaining > 0) continue;
      }
    }

    if (pdfium._FPDFPage_RemoveObject(page, obj)) {
      pdfium._FPDFPageObj_Destroy(obj);
      removedObjects++;
    }
  }
  return removedObjects;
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

  try {
    const removedObjects = redactPageObjects(pdfium, page, boxes, boundsPtr);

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

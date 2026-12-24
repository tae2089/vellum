import type { AnnotationRect, RedactionRegion, RedactionResult } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import type { PageInfo, Rotation } from "../types.js";
import type { PdfiumModule } from "./pdfium-types.js";

const FPDF_FILLMODE_WINDING = 2;
const FPDF_PAGEOBJ_FORM = 5;
const DEVICE_COORD_SCALE = 10000;

const utf8Encoder = new TextEncoder();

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
  _FPDFPage_RemoveAnnot?: (page: number, index: number) => number;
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

function readAnnotBox(pdfium: PdfiumModule, annot: number, rectPtr: number): PdfBox | null {
  if (!pdfium._FPDFAnnot_GetRect(annot, rectPtr)) return null;
  const base = rectPtr >> 2;
  const x1 = pdfium.HEAPF32[base];
  const y1 = pdfium.HEAPF32[base + 1];
  const x2 = pdfium.HEAPF32[base + 2];
  const y2 = pdfium.HEAPF32[base + 3];
  return {
    left: Math.min(x1, x2),
    bottom: Math.min(y1, y2),
    right: Math.max(x1, x2),
    top: Math.max(y1, y2),
  };
}

function clearAnnotTextFields(pdfium: PdfiumModule, annot: number): void {
  if (typeof pdfium._FPDFAnnot_SetStringValue !== "function") return;
  const emptyPtr = pdfium._malloc(2);
  pdfium.HEAPU8[emptyPtr] = 0;
  pdfium.HEAPU8[emptyPtr + 1] = 0;
  try {
    for (const key of ["Contents", "T", "V", "AS", "TU", "RV"]) {
      const bytes = utf8Encoder.encode(key);
      const keyPtr = pdfium._malloc(bytes.byteLength + 1);
      pdfium.HEAPU8.set(bytes, keyPtr);
      pdfium.HEAPU8[keyPtr + bytes.byteLength] = 0;
      try {
        pdfium._FPDFAnnot_SetStringValue(annot, keyPtr, emptyPtr);
      } finally {
        pdfium._free(keyPtr);
      }
    }
  } finally {
    pdfium._free(emptyPtr);
  }
}

function redactPageAnnotations(
  pdfium: ExtendedPdfiumModule,
  page: number,
  boxes: PdfBox[],
  boundsPtr: number,
): number {
  if (
    typeof pdfium._FPDFPage_GetAnnotCount !== "function" ||
    typeof pdfium._FPDFPage_GetAnnot !== "function" ||
    typeof pdfium._FPDFAnnot_GetRect !== "function"
  ) {
    return 0;
  }

  const annotCount = pdfium._FPDFPage_GetAnnotCount(page);
  let removed = 0;
  for (let i = annotCount - 1; i >= 0; i--) {
    const annot = pdfium._FPDFPage_GetAnnot(page, i);
    if (!annot) continue;
    let closed = false;
    try {
      const annotBox = readAnnotBox(pdfium, annot, boundsPtr);
      if (!annotBox || !boxes.some((target) => pdfBoxesIntersect(annotBox, target))) {
        continue;
      }
      clearAnnotTextFields(pdfium, annot);
      pdfium._FPDFPage_CloseAnnot(annot);
      closed = true;
      if (
        typeof pdfium._FPDFPage_RemoveAnnot !== "function" ||
        !pdfium._FPDFPage_RemoveAnnot(page, i)
      ) {
        throw new VellumError(
          "PAGE_OPERATION_FAILED",
          "Failed to remove redacted annotation from page.",
        );
      }
      removed++;
    } finally {
      if (!closed) {
        pdfium._FPDFPage_CloseAnnot(annot);
      }
    }
  }
  return removed;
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
  pdfium: ExtendedPdfiumModule,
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

  const boundsPtr = pdfium._malloc(16);

  try {
    const boxes = rects.map(
      (r) =>
        rectToPdfBoxViaDevice(pdfium, page, r, boundsPtr) ??
        denormalizeToPdfRect(r, pageInfo.width, pageInfo.height, pageInfo.rotation),
    );
    const removedPageObjects = redactPageObjects(pdfium, page, boxes, boundsPtr);
    const removedAnnots = redactPageAnnotations(pdfium, page, boxes, boundsPtr);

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
    return removedPageObjects + removedAnnots;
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

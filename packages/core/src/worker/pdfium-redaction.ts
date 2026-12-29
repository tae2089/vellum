import type { AnnotationRect, RedactionRegion, RedactionResult } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import type { PageInfo, Rotation } from "../types.js";
import { markDocNeedsPostSaveAnnotScrub } from "./pdf-redact-save-hook.js";
import { withRedactedAnnotNameCollector } from "./pdfium-redaction-annot.js";
import { withRedactionWasmCore } from "./pdfium-redaction-jpeg.js";
import { createWorkBudget, type PageTextWorkBudget } from "./pdfium-redaction-partial.js";
import { executeType3BatchRedactions, runPhaseABatch } from "./pdfium-redaction-type3-exec.js";
import {
  assertNoTextRemainsInBoxes,
  canVerifySavedBytes,
  verifySavedRedaction,
} from "./pdfium-redaction-verify.js";
import type { PdfiumModule, VellumCoreModule } from "./pdfium-types.js";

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
  /** Optional Rust WASM core module to accelerate batch Type 3 content-stream redaction (#3956). */
  core?: VellumCoreModule;
  /** Keep PDF `/Info` and XMP `/Metadata` intact (default `false`: clears both on redaction). */
  preserveMetadata?: boolean;
  /** Optional callback to reload verified Type 3 candidate bytes instead of in-place page import (#3966). */
  reloadDocBytes?: (bytes: Uint8Array) => number;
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

function commitMasksAndVerify(
  pdfium: ExtendedPdfiumModule,
  page: number,
  pageIndex: number,
  boxes: readonly PdfBox[],
): void {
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
      `Failed to commit redaction content stream on page ${pageIndex + 1}.`,
      { details: { pageIndex } },
    );
  }
  assertNoTextRemainsInBoxes(pdfium, page, [...boxes], pageIndex);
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
  for (const pageIndex of grouped.keys()) {
    if (!pages[pageIndex]) {
      throw new VellumError("INVALID_PAGE_INDEX", `Invalid PDF page index: ${pageIndex}`, {
        details: { pageIndex },
      });
    }
  }
  const extPdfium = pdfium as ExtendedPdfiumModule;
  const effectiveFieldNames = redactedFieldNames ?? new Set<string>();
  const effectiveTokens = redactedTokens ?? new Set<string>();
  const removedAnnotNames = new Set<string>();
  const { result: phaseA, removedAnnotCount } = withRedactionWasmCore(options?.core, () =>
    withRedactedAnnotNameCollector(removedAnnotNames, () =>
      runPhaseABatch(
        extPdfium,
        docHandle,
        pages,
        grouped,
        budget,
        effectiveFieldNames,
        docBytes,
        effectiveTokens,
        (page, pageInfo, rects, cropBox, boundsPtr) =>
          rects.map(
            (r) =>
              rectToPdfBoxViaDevice(extPdfium, page, r, boundsPtr) ??
              denormalizeToPdfRect(r, pageInfo.width, pageInfo.height, pageInfo.rotation, cropBox),
          ),
        (p, idx, b) => commitMasksAndVerify(extPdfium, p, idx, b),
      ),
    ),
  );
  const annotScrub =
    removedAnnotCount > 0 || effectiveFieldNames.size > 0 || removedAnnotNames.size > 0
      ? {
          redactedFieldNames: effectiveFieldNames,
          redactedAnnotNames: removedAnnotNames,
          pruneUnreachable: removedAnnotCount > 0,
        }
      : undefined;
  markDocNeedsPostSaveAnnotScrub(pdfium, docHandle, {
    redactedFieldNames: effectiveFieldNames,
    redactedAnnotNames: removedAnnotNames,
    pruneUnreachable: removedAnnotCount > 0,
    redactedTokens: effectiveTokens,
    redactionApplied: true,
    preserveMetadata: options?.preserveMetadata === true,
    core: options?.core,
  });
  let currentDocHandle = docHandle;
  const reloadWrapped = options?.reloadDocBytes
    ? (next: Uint8Array) => {
        currentDocHandle = options.reloadDocBytes?.(next) ?? currentDocHandle;
        markDocNeedsPostSaveAnnotScrub(pdfium, currentDocHandle, {
          redactedFieldNames: effectiveFieldNames,
          redactedAnnotNames: removedAnnotNames,
          pruneUnreachable: removedAnnotCount > 0,
          redactedTokens: effectiveTokens,
          redactionApplied: true,
          preserveMetadata: options?.preserveMetadata === true,
          core: options?.core,
        });
        return currentDocHandle;
      }
    : undefined;
  let removedObjects = phaseA.removedObjects;
  const rasterizedPages: number[] = [];
  const warnings = [...phaseA.warnings];
  const expectations = [...phaseA.expectations];
  if (phaseA.type3Targets.length > 0) {
    const batchRes = executeType3BatchRedactions(
      extPdfium,
      currentDocHandle,
      phaseA.type3Targets,
      (p, idx, b) => commitMasksAndVerify(extPdfium, p, idx, b),
      docBytes,
      phaseA.needsFreshSnapshot || removedAnnotCount > 0,
      options?.password,
      options?.core,
      annotScrub,
      effectiveTokens,
      options?.preserveMetadata === true,
      reloadWrapped,
    );
    removedObjects += batchRes.removedObjects;
    rasterizedPages.push(...batchRes.rasterizedPages);
    warnings.push(...batchRes.warnings);
    expectations.push(...batchRes.expectations);
  }
  const pagesModified = grouped.size;
  if (pagesModified > 0 && (options?.verifySaved ?? canVerifySavedBytes(pdfium))) {
    verifySavedRedaction(pdfium, currentDocHandle, expectations, { password: options?.password });
  }
  return {
    pagesModified,
    removedObjects,
    appliedRegions: phaseA.appliedRegions,
    ...(rasterizedPages.length > 0 ? { rasterizedPages } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

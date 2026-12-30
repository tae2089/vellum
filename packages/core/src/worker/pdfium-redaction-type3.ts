import { VellumError } from "../errors.js";
import { parseIndirectObjects } from "../pdf-object-parser.js";
import { decodeRawLatin1 } from "../pdf-raw-latin1.js";
import { scanPdfReferences } from "../pdf-reference-scan.js";
import { resolveLatestPdfTrailer } from "../pdf-trailer-resolve.js";
import { resolveOrderedPages } from "../searchable-pdf-writer.js";
import type { PageInfo } from "../types.js";
import type { PdfBox } from "./pdfium-redaction.js";
import type { PartialRedactPdfiumModule } from "./pdfium-redaction-partial.js";
import { readSafeCharBox } from "./pdfium-redaction-text.js";
import { checkedMalloc } from "./wasm-memory.js";

/** Pads zero-height/zero-width redaction boxes so unembedded CJK lines cannot slip through (#699). */
export function padDegenerateBox(box: PdfBox): PdfBox {
  const minH = box.top - box.bottom < 1 ? 6 : 0;
  const minW = box.right - box.left < 1 ? 2 : 0;
  return minH > 0 || minW > 0
    ? {
        left: box.left - minW,
        bottom: box.bottom - minH,
        right: box.right + minW,
        top: box.top + minH,
      }
    : box;
}

/** Counts non-whitespace characters strictly outside `boxes` for char-loss guard (#701). */
export function countUnredactedChars(
  pdfium: PartialRedactPdfiumModule,
  page: number,
  boxes: PdfBox[],
): number {
  const tp = pdfium._FPDFText_LoadPage?.(page) ?? 0;
  if (!tp) return 0;
  const ptr = checkedMalloc(pdfium, 48, "count unredacted chars");
  let count = 0;
  try {
    const total = pdfium._FPDFText_CountChars(tp);
    for (let i = 0; i < total; i++) {
      const code = pdfium._FPDFText_GetUnicode(tp, i);
      if (code <= 0x20 || /\s/.test(String.fromCodePoint(code))) continue;
      const box = readSafeCharBox(pdfium, tp, i, ptr);
      if (!box) continue;
      const cx = (box.left + box.right) / 2;
      const cy = (box.bottom + box.top) / 2;
      if (!boxes.some((b) => cx >= b.left && cx <= b.right && cy >= b.bottom && cy <= b.top)) {
        count += 1;
      }
    }
    return count;
  } finally {
    pdfium._free(ptr);
    pdfium._FPDFText_ClosePage(tp);
  }
}

const FPDF_BITMAP_BGRA = 4;

export function hasType3FontInPdf(pdfBytes?: Uint8Array): boolean {
  if (!pdfBytes || pdfBytes.byteLength === 0) return false;
  return /\/Subtype\s*\/Type3\b/.test(decodeRawLatin1(pdfBytes));
}

function dictReferencesType3Font(dictBody: string, objMap: ReadonlyMap<number, string>): boolean {
  let resourcesText = dictBody;
  const resRef = /\/Resources\s+(\d+)\s+\d+\s+R/.exec(resourcesText)?.[1];
  if (resRef) resourcesText = objMap.get(Number.parseInt(resRef, 10)) ?? resourcesText;
  if (/\/Subtype\s*\/Type3\b/.test(resourcesText)) return true;
  let fontText = resourcesText;
  const fontRef = /\/Font\s+(\d+)\s+\d+\s+R/.exec(fontText)?.[1];
  if (fontRef) fontText = objMap.get(Number.parseInt(fontRef, 10)) ?? fontText;
  for (const { objectNumber } of scanPdfReferences(fontText)) {
    const body = objMap.get(objectNumber) ?? "";
    if (/\/Subtype\s*\/Type3\b/.test(body)) return true;
  }
  return false;
}

/** Detects whether a specific page (including inherited `/Parent` `/Resources`) references a `/Subtype /Type3` font (#641, #701). */
export function pageUsesType3Font(pdfBytes: Uint8Array | undefined, pageIndex: number): boolean {
  if (!pdfBytes || pdfBytes.byteLength === 0 || !hasType3FontInPdf(pdfBytes)) return false;
  const trailer = resolveLatestPdfTrailer(pdfBytes);
  if (!trailer?.rootObjNum) return true;
  const objMap = new Map<number, string>();
  for (const obj of parseIndirectObjects(pdfBytes)) {
    objMap.set(obj.objectNumber, decodeRawLatin1(obj.bodyBytes));
  }
  const target = resolveOrderedPages(trailer.rootObjNum, objMap)[pageIndex];
  if (!target) return true;
  let curDict: string | undefined = target.dictBody;
  const seen = new Set<string>();
  while (curDict && !seen.has(curDict)) {
    seen.add(curDict);
    if (dictReferencesType3Font(curDict, objMap)) return true;
    const parentRef: string | undefined = /\/Parent\s+(\d+)\s+\d+\s+R/.exec(curDict)?.[1];
    curDict = parentRef ? objMap.get(Number.parseInt(parentRef, 10)) : undefined;
  }
  return false;
}

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
interface FontNamePdfium extends PartialRedactPdfiumModule {
  _FPDFFont_GetBaseFontName?: (font: number, bufPtr: number, len: number) => number;
  _FPDFFont_GetFamilyName?: (font: number, bufPtr: number, len: number) => number;
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

function isType3TextObj(fMod: FontNamePdfium, obj: number, bufPtr: number): boolean {
  const font = fMod._FPDFTextObj_GetFont?.(obj) ?? 0;
  if (!font) return false;
  const baseLen = fMod._FPDFFont_GetBaseFontName?.(font, bufPtr, 256) ?? -1;
  const famLen = fMod._FPDFFont_GetFamilyName?.(font, bufPtr, 256) ?? -1;
  return baseLen === 1 && famLen <= 1;
}

function walkContainerForType3(
  fMod: FontNamePdfium,
  container: number,
  isForm: boolean,
  depth: number,
  bufPtr: number,
): boolean {
  if (depth > 16) return false;
  const count = isForm
    ? (fMod._FPDFFormObj_CountObjects?.(container) ?? 0)
    : fMod._FPDFPage_CountObjects(container);
  for (let i = 0; i < count; i++) {
    const obj = isForm
      ? (fMod._FPDFFormObj_GetObject?.(container, i) ?? 0)
      : fMod._FPDFPage_GetObject(container, i);
    if (!obj) continue;
    const objType = fMod._FPDFPageObj_GetType(obj);
    if (objType === 5 && walkContainerForType3(fMod, obj, true, depth + 1, bufPtr)) return true;
    if (objType === 1 && isType3TextObj(fMod, obj, bufPtr)) return true;
  }
  return false;
}

/**
 * Inspects live PDFium page objects (including Form XObjects) to catch Type 3 fonts
 * even when compressed inside `/ObjStm` or inherited from parent `/Pages` nodes (#701).
 */
export function pageObjectsUseType3Font(pdfium: PartialRedactPdfiumModule, page: number): boolean {
  const fMod = pdfium as FontNamePdfium;
  if (
    typeof fMod._FPDFTextObj_GetFont !== "function" ||
    typeof fMod._FPDFFont_GetBaseFontName !== "function"
  ) {
    return false;
  }
  const bufPtr = checkedMalloc(pdfium, 256, "type3 font name");
  try {
    return walkContainerForType3(fMod, page, false, 0, bufPtr);
  } finally {
    pdfium._free(bufPtr);
  }
}

export function readPageCropBox(
  pdfium: PartialRedactPdfiumModule,
  page: number,
  pageInfo: PageInfo,
): [number, number, number, number] {
  if (
    typeof pdfium._FPDFPage_GetCropBox !== "function" &&
    typeof pdfium._FPDFPage_GetMediaBox !== "function"
  ) {
    return [0, 0, pageInfo.width, pageInfo.height];
  }
  const ptr = checkedMalloc(pdfium, 16, "type3 crop box");
  try {
    const ok =
      pdfium._FPDFPage_GetCropBox?.(page, ptr, ptr + 4, ptr + 8, ptr + 12) ||
      pdfium._FPDFPage_GetMediaBox?.(page, ptr, ptr + 4, ptr + 8, ptr + 12);
    if (ok) {
      const b = ptr >> 2;
      const x0 = pdfium.HEAPF32[b] ?? 0;
      const y0 = pdfium.HEAPF32[b + 1] ?? 0;
      const x1 = pdfium.HEAPF32[b + 2] ?? pageInfo.width;
      const y1 = pdfium.HEAPF32[b + 3] ?? pageInfo.height;
      if (x1 > x0 && y1 > y0) return [x0, y0, x1, y1];
    }
  } finally {
    pdfium._free(ptr);
  }
  return [0, 0, pageInfo.width, pageInfo.height];
}

function projectCorner(
  pdfium: PartialRedactPdfiumModule,
  page: number,
  px: number,
  py: number,
  crop: [number, number, number, number],
  rot: number,
  w: number,
  h: number,
  devPtr: number,
): [number, number] {
  if (
    typeof pdfium._FPDF_PageToDevice === "function" &&
    pdfium._FPDF_PageToDevice(page, 0, 0, w, h, 0, px, py, devPtr, devPtr + 4)
  ) {
    return [pdfium.HEAP32[devPtr >> 2] ?? 0, pdfium.HEAP32[(devPtr + 4) >> 2] ?? 0];
  }
  const [cx0, cy0, cx1, cy1] = crop;
  const cw = Math.max(1, cx1 - cx0);
  const ch = Math.max(1, cy1 - cy0);
  if (rot === 1) return [((py - cy0) / ch) * w, ((px - cx0) / cw) * h];
  if (rot === 2) return [((cx1 - px) / cw) * w, ((py - cy0) / ch) * h];
  if (rot === 3) return [((cy1 - py) / ch) * w, ((cx1 - px) / cw) * h];
  return [((px - cx0) / cw) * w, ((cy1 - py) / ch) * h];
}

function projectBoxToBitmapRect(
  pdfium: PartialRedactPdfiumModule,
  page: number,
  b: PdfBox,
  crop: [number, number, number, number],
  rot: number,
  w: number,
  h: number,
  devPtr: number,
): { x0: number; y0: number; x1: number; y1: number } {
  const corners = [
    [b.left, b.bottom],
    [b.right, b.bottom],
    [b.left, b.top],
    [b.right, b.top],
  ] as const;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const [px, py] of corners) {
    const [dx, dy] = projectCorner(pdfium, page, px, py, crop, rot, w, h, devPtr);
    if (dx < minX) minX = dx;
    if (dx > maxX) maxX = dx;
    if (dy < minY) minY = dy;
    if (dy > maxY) maxY = dy;
  }
  return {
    x0: Math.max(0, Math.floor(minX)),
    y0: Math.max(0, Math.floor(minY)),
    x1: Math.min(w, Math.ceil(maxX)),
    y1: Math.min(h, Math.ceil(maxY)),
  };
}

export function getType3PlacementMatrix(
  crop: [number, number, number, number],
  rot: number,
): [number, number, number, number, number, number] {
  const [cx0, cy0, cx1, cy1] = crop;
  const cw = cx1 - cx0;
  const ch = cy1 - cy0;
  if (rot === 1) return [0, ch, -cw, 0, cx1, cy0];
  if (rot === 2) return [-cw, 0, 0, -ch, cx1, cy1];
  if (rot === 3) return [0, -ch, cw, 0, cx0, cy1];
  return [cw, 0, 0, ch, cx0, cy0];
}

function assertPixelsBlack(
  heap: Uint8Array,
  bufPtr: number,
  stride: number,
  rect: { x0: number; y0: number; x1: number; y1: number },
  pageIndex: number,
): void {
  for (let y = rect.y0; y < rect.y1; y++) {
    const row = bufPtr + y * stride;
    for (let x = rect.x0; x < rect.x1; x++) {
      const px = row + x * 4;
      if ((heap[px] ?? 0) !== 0 || (heap[px + 1] ?? 0) !== 0 || (heap[px + 2] ?? 0) !== 0) {
        throw new VellumError(
          "PAGE_OPERATION_FAILED",
          `Type 3 raster redaction verification failed on page ${pageIndex + 1}.`,
          { details: { pageIndex } },
        );
      }
    }
  }
}

function replacePageObjectsWithBitmap(
  pdfium: PartialRedactPdfiumModule,
  docHandle: number,
  page: number,
  bmp: number,
  crop: [number, number, number, number],
  rot: number,
): number {
  const objCount = pdfium._FPDFPage_CountObjects(page);
  for (let i = objCount - 1; i >= 0; i--) {
    const obj = pdfium._FPDFPage_GetObject(page, i);
    if (obj && pdfium._FPDFPage_RemoveObject(page, obj)) pdfium._FPDFPageObj_Destroy(obj);
  }
  const imgObj = pdfium._FPDFPageObj_NewImageObj?.(docHandle) ?? 0;
  if (!imgObj || !pdfium._FPDFImageObj_SetBitmap?.(0, 0, imgObj, bmp)) {
    if (imgObj) pdfium._FPDFPageObj_Destroy(imgObj);
    return 0;
  }
  const [ma, mb, mc, md, me, mf] = getType3PlacementMatrix(crop, rot);
  pdfium._FPDFImageObj_SetMatrix?.(imgObj, ma, mb, mc, md, me, mf);
  pdfium._FPDFPage_InsertObject(page, imgObj);
  return objCount;
}

function hasType3RasterApis(pdfium: PartialRedactPdfiumModule): boolean {
  return (
    typeof pdfium._FPDFPageObj_NewImageObj === "function" &&
    typeof pdfium._FPDFImageObj_SetBitmap === "function" &&
    typeof pdfium._FPDFImageObj_SetMatrix === "function"
  );
}

/**
 * Rasterizes a page using Type 3 fonts at ~144 DPI respecting `/Rotate`, `/CropBox`,
 * and non-zero `/MediaBox` origins, verifying every redacted pixel is black (#532, #641).
 */
export function redactType3PageViaRaster(
  pdfium: PartialRedactPdfiumModule,
  docHandle: number,
  page: number,
  pageInfo: PageInfo,
  boxes: PdfBox[],
): number {
  if (!hasType3RasterApis(pdfium)) return 0;
  const crop = readPageCropBox(pdfium, page, pageInfo);
  const rot = (pdfium._FPDFPage_GetRotation?.(page) ?? 0) & 3;
  const cw = Math.max(1, crop[2] - crop[0]);
  const ch = Math.max(1, crop[3] - crop[1]);
  const w = Math.max(1, Math.min(2400, Math.round((rot === 1 || rot === 3 ? ch : cw) * 2)));
  const h = Math.max(1, Math.min(3200, Math.round((rot === 1 || rot === 3 ? cw : ch) * 2)));
  const stride = w * 4;
  const bufPtr = checkedMalloc(pdfium, stride * h, "type3 redact bitmap");
  const devPtr = checkedMalloc(pdfium, 8, "type3 dev coords");
  const bmp = pdfium._FPDFBitmap_CreateEx(w, h, FPDF_BITMAP_BGRA, bufPtr, stride);
  if (!bmp) {
    pdfium._free(devPtr);
    pdfium._free(bufPtr);
    return 0;
  }
  try {
    pdfium._FPDFBitmap_FillRect(bmp, 0, 0, w, h, 0xffffffff);
    pdfium._FPDF_RenderPageBitmap(bmp, page, 0, 0, w, h, 0, 0);
    for (const b of boxes) {
      const r = projectBoxToBitmapRect(pdfium, page, b, crop, rot, w, h, devPtr);
      if (r.x1 <= r.x0 || r.y1 <= r.y0) continue;
      pdfium._FPDFBitmap_FillRect(bmp, r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0, 0xff000000);
      assertPixelsBlack(pdfium.HEAPU8, bufPtr, stride, r, pageInfo.pageIndex);
    }
    return replacePageObjectsWithBitmap(pdfium, docHandle, page, bmp, crop, rot);
  } finally {
    pdfium._FPDFBitmap_Destroy(bmp);
    pdfium._free(devPtr);
    pdfium._free(bufPtr);
  }
}

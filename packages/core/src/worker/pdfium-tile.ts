import { VellumError } from "../errors.js";
import type { Rotation } from "../types.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { assertSafeRenderDimensions } from "./render-limits.js";
import { checkedMalloc } from "./wasm-memory.js";

const FPDF_BITMAP_BGRA = 4;
const FPDF_ANNOT = 0x01;
const FPDF_LCD_TEXT = 0x02;

export interface TileRenderRequest {
  pageIndex: number;
  fullWidth: number;
  fullHeight: number;
  tileX: number;
  tileY: number;
  tileWidth: number;
  tileHeight: number;
  rotation: Rotation;
}

export interface TileRenderResult {
  width: number;
  height: number;
  pixels: ArrayBuffer;
}

function swizzleBgraToRgba(src: Uint8Array, width: number, height: number): Uint8ClampedArray {
  const pixelCount = width * height;
  const dst = new Uint8ClampedArray(pixelCount * 4);
  for (let i = 0; i < pixelCount; i++) {
    const offset = i * 4;
    dst[offset] = src[offset + 2] ?? 0;
    dst[offset + 1] = src[offset + 1] ?? 0;
    dst[offset + 2] = src[offset] ?? 0;
    dst[offset + 3] = src[offset + 3] ?? 255;
  }
  return dst;
}

/**
 * Renders a clipped rectangular tile from a PDF page at high zoom without allocating
 * a full-page bitmap. PDFium draws the full page shifted by `(-tileX, -tileY)` into
 * a tile-sized `tileWidth x tileHeight` BGRA buffer.
 */
export function renderPdfPageTile(
  pdfium: PdfiumModule,
  docHandle: number,
  req: TileRenderRequest,
): TileRenderResult {
  const { pageIndex, fullWidth, fullHeight, tileX, tileY, tileWidth, tileHeight, rotation } = req;
  assertSafeRenderDimensions(tileWidth, tileHeight);
  if (
    !Number.isFinite(fullWidth) ||
    !Number.isFinite(fullHeight) ||
    fullWidth <= 0 ||
    fullHeight <= 0
  ) {
    throw new VellumError(
      "RENDER_FAILED",
      `Invalid full-page dimensions (${fullWidth}x${fullHeight}) for tile render.`,
      { details: { pageIndex } },
    );
  }
  const page = pdfium._FPDF_LoadPage(docHandle, pageIndex);
  if (!page) {
    throw new VellumError("RENDER_FAILED", `Failed to load PDF page ${pageIndex + 1} for tile.`, {
      details: { pageIndex },
    });
  }

  const byteSize = tileWidth * tileHeight * 4;
  const bufPtr = checkedMalloc(pdfium, byteSize, "render tile bitmap");
  const bitmap = pdfium._FPDFBitmap_CreateEx(
    tileWidth,
    tileHeight,
    FPDF_BITMAP_BGRA,
    bufPtr,
    tileWidth * 4,
  );
  if (!bitmap) {
    pdfium._free(bufPtr);
    pdfium._FPDF_ClosePage(page);
    throw new VellumError(
      "RENDER_FAILED",
      `Failed to allocate tile bitmap for page ${pageIndex + 1}`,
      {
        details: { pageIndex, tileX, tileY, tileWidth, tileHeight },
      },
    );
  }

  try {
    pdfium._FPDFBitmap_FillRect(bitmap, 0, 0, tileWidth, tileHeight, 0xffffffff);
    pdfium._FPDF_RenderPageBitmap(
      bitmap,
      page,
      -Math.round(tileX),
      -Math.round(tileY),
      Math.round(fullWidth),
      Math.round(fullHeight),
      (rotation / 90) & 3,
      FPDF_ANNOT | FPDF_LCD_TEXT,
    );
    const rgba = swizzleBgraToRgba(
      pdfium.HEAPU8.subarray(bufPtr, bufPtr + byteSize),
      tileWidth,
      tileHeight,
    );
    return {
      width: tileWidth,
      height: tileHeight,
      pixels: rgba.buffer as ArrayBuffer,
    };
  } finally {
    pdfium._FPDFBitmap_Destroy(bitmap);
    pdfium._free(bufPtr);
    pdfium._FPDF_ClosePage(page);
  }
}

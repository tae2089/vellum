import type { PdfiumModule } from "./pdfium-types.js";
import { withWasmBuffers } from "./wasm-memory.js";

type GetColor = (obj: number, r: number, g: number, b: number, a: number) => number;
type Rgba = [number, number, number, number];

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
export interface PdfiumTextStyleBindings {
  _FPDFPageObj_GetFillColor?: GetColor;
  _FPDFPageObj_GetStrokeColor?: GetColor;
  _FPDFPageObj_SetStrokeColor?: PdfiumModule["_FPDFPageObj_SetFillColor"];
  _FPDFTextObj_GetTextRenderMode?: (obj: number) => number;
  _FPDFTextObj_SetTextRenderMode?: (obj: number, mode: number) => number;
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

type StyleModule = PdfiumModule & Required<PdfiumTextStyleBindings>;

function supportsStyle(pdfium: PdfiumModule & PdfiumTextStyleBindings): pdfium is StyleModule {
  return (
    typeof pdfium._FPDFPageObj_GetFillColor === "function" &&
    typeof pdfium._FPDFPageObj_SetFillColor === "function" &&
    typeof pdfium._FPDFPageObj_GetStrokeColor === "function" &&
    typeof pdfium._FPDFPageObj_SetStrokeColor === "function" &&
    typeof pdfium._FPDFTextObj_GetTextRenderMode === "function" &&
    typeof pdfium._FPDFTextObj_SetTextRenderMode === "function"
  );
}

function readColor(pdfium: StyleModule, obj: number, ptr: number, get: GetColor): Rgba | null {
  // Each channel is an unsigned int output. Leave unwritten channels out of range.
  pdfium.HEAPU8.fill(0xff, ptr, ptr + 16);
  if (!get.call(pdfium, obj, ptr, ptr + 4, ptr + 8, ptr + 12)) return null;
  const heap = pdfium.HEAPU8;
  const view = new DataView(heap.buffer, heap.byteOffset + ptr, 16);
  const rgba: Rgba = [
    view.getUint32(0, true),
    view.getUint32(4, true),
    view.getUint32(8, true),
    view.getUint32(12, true),
  ];
  return rgba.every((channel) => channel <= 255) ? rgba : null;
}

function readStyle(pdfium: StyleModule, obj: number, ptr: number) {
  const mode = pdfium._FPDFTextObj_GetTextRenderMode(obj);
  // PDF text rendering modes run from fill (0) through clip (7). -1 means unknown.
  if (!Number.isInteger(mode) || mode < 0 || mode > 7) return null;
  const fill = readColor(pdfium, obj, ptr, pdfium._FPDFPageObj_GetFillColor);
  const stroke = readColor(pdfium, obj, ptr, pdfium._FPDFPageObj_GetStrokeColor);
  return fill && stroke ? { mode, fill, stroke } : null;
}

/** The caller owns the detached replacement and must discard it on failure. */
export function copyTextStyle(
  pdfium: PdfiumModule & PdfiumTextStyleBindings,
  source: number,
  target: number,
): boolean {
  if (!source || !target || source === target || !supportsStyle(pdfium)) return false;
  try {
    return withWasmBuffers(pdfium, ({ malloc }) => {
      const ptr = malloc(16, "text object color");
      const style = readStyle(pdfium, source, ptr);
      if (!style) return false;
      if (!pdfium._FPDFPageObj_SetFillColor(target, ...style.fill)) return false;
      if (!pdfium._FPDFPageObj_SetStrokeColor(target, ...style.stroke)) return false;
      if (!pdfium._FPDFTextObj_SetTextRenderMode(target, style.mode)) return false;
      const result = readStyle(pdfium, target, ptr);
      return (
        result?.mode === style.mode &&
        result.fill.every((channel, i) => channel === style.fill[i]) &&
        result.stroke.every((channel, i) => channel === style.stroke[i])
      );
    });
  } catch {
    return false;
  }
}

import type { PdfiumModule } from "./pdfium-types.js";
import { withWasmBuffers } from "./wasm-memory.js";

/** A widget can inherit MaxLen from a parent field. Only linked handles belong to us. */
export function textLimit(pdfium: PdfiumModule, widget: number): number | undefined {
  if (!pdfium._FPDFAnnot_GetNumberValue) return;
  return withWasmBuffers(pdfium, ({ malloc, utf8 }) => {
    const key = utf8("MaxLen");
    const parent = utf8("Parent");
    const out = malloc(4);
    let annot = widget;
    try {
      for (let depth = 0; annot && depth < 32; depth++) {
        if (pdfium._FPDFAnnot_GetNumberValue?.(annot, key, out)) {
          return validLimit(pdfium.HEAPF32[out >>> 2]);
        }
        const next = pdfium._FPDFAnnot_GetLinkedAnnot?.(annot, parent) ?? 0;
        if (annot !== widget) pdfium._FPDFPage_CloseAnnot(annot);
        annot = next;
      }
    } finally {
      if (annot && annot !== widget) pdfium._FPDFPage_CloseAnnot(annot);
    }
    return undefined;
  });
}

function validLimit(n: number) {
  return Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : undefined;
}

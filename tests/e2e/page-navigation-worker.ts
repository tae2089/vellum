import { loadPdfiumModule } from "../../packages/core/dist/worker/pdfium-loader.js";
import type { PdfiumModule } from "../../packages/core/dist/worker/pdfium-types.js";
import { withWasmBuffers } from "../../packages/core/dist/worker/wasm-memory.js";

interface MetadataModule extends PdfiumModule {
  // biome-ignore lint/style/useNamingConvention: PDFium C API
  _FPDF_GetMetaText(doc: number, key: number, buffer: number, size: number): number;
}

interface Inspection {
  wasm: string;
  pdf: Uint8Array;
  title: string;
  author: string;
}

// The viewer title may fall back to a file name. Inspect the saved /Info values instead.
function readInfo(pdfium: MetadataModule, input: Inspection) {
  return withWasmBuffers(pdfium, ({ bytes, utf8, malloc }) => {
    const handle = pdfium._FPDF_LoadMemDocument(bytes(input.pdf), input.pdf.byteLength, 0);
    if (!handle) throw new Error("Could not reopen the saved document");
    try {
      function read(field: string) {
        const key = utf8(field);
        const length = pdfium._FPDF_GetMetaText(handle, key, 0, 0);
        if (length <= 2) return "";
        const ptr = malloc(length);
        if (pdfium._FPDF_GetMetaText(handle, key, ptr, length) !== length) {
          throw new Error("Incomplete metadata read");
        }
        return new TextDecoder("utf-16le").decode(pdfium.HEAPU8.slice(ptr, ptr + length - 2));
      }
      return { title: read("Title") === input.title, author: read("Author") === input.author };
    } finally {
      pdfium._FPDF_CloseDocument(handle);
    }
  });
}

self.onmessage = async ({ data }: MessageEvent<Inspection>) => {
  try {
    const pdfium = (await loadPdfiumModule(data.wasm)) as MetadataModule;
    self.postMessage(readInfo(pdfium, data));
  } catch {
    self.postMessage(null);
  }
};

// Independent PDFium reading of the same local attachments as the public SDK.
// The WASM module and all native handles stay in this dedicated test Worker.
import { loadPdfiumModule } from "../../packages/core/dist/worker/pdfium-loader.js";
import type { PdfiumModule } from "../../packages/core/dist/worker/pdfium-types.js";
import { withWasmBuffers } from "../../packages/core/dist/worker/wasm-memory.js";

// biome-ignore-start lint/style/useNamingConvention: PDFium attachment C API
interface AttachmentModule extends PdfiumModule {
  _FPDFDoc_GetAttachmentCount(document: number): number;
  _FPDFDoc_GetAttachment(document: number, index: number): number;
  _FPDFAttachment_GetName(attachment: number, buffer: number, capacity: number): number;
  _FPDFAttachment_GetFile(
    attachment: number,
    buffer: number,
    capacity: number,
    length: number,
  ): number;
}
// biome-ignore-end lint/style/useNamingConvention: PDFium attachment C API

function readAttachment(pdfium: AttachmentModule, doc: number, index: number) {
  const handle = pdfium._FPDFDoc_GetAttachment(doc, index);
  if (!handle) throw new Error("Missing PDFium attachment handle");
  return withWasmBuffers(pdfium, ({ malloc }) => {
    const length = pdfium._FPDFAttachment_GetName(handle, 0, 0);
    if (length < 2) throw new Error("Missing PDFium attachment name");
    const name = malloc(length, "attachment file name");
    if (pdfium._FPDFAttachment_GetName(handle, name, length) !== length) {
      throw new Error("Could not read PDFium attachment name");
    }
    // PDFium includes the terminating UTF-16 NUL in the byte count.
    const fileName = new TextDecoder("utf-16le").decode(
      pdfium.HEAPU8.slice(name, name + length - 2),
    );
    const outLength = malloc(4, "attachment length");
    if (!pdfium._FPDFAttachment_GetFile(handle, 0, 0, outLength)) {
      throw new Error("Could not measure PDFium attachment");
    }
    const size = pdfium.HEAP32[outLength >> 2];
    const start = malloc(size, "attachment data");
    if (
      !pdfium._FPDFAttachment_GetFile(handle, start, size, outLength) ||
      pdfium.HEAP32[outLength >> 2] !== size
    ) {
      throw new Error("Could not read PDFium attachment");
    }
    return { fileName, size, data: pdfium.HEAPU8.slice(start, start + size) };
  });
}

function inspect(pdfium: AttachmentModule, source: Uint8Array) {
  return withWasmBuffers(pdfium, ({ bytes }) => {
    const doc = pdfium._FPDF_LoadMemDocument(bytes(source, "sample.pdf"), source.length, 0);
    if (!doc) throw new Error("PDFium could not open sample.pdf");
    try {
      const count = pdfium._FPDFDoc_GetAttachmentCount(doc);
      const attachments = Array.from({ length: count }, (_, i) => readAttachment(pdfium, doc, i));
      return { count, attachments };
    } finally {
      pdfium._FPDF_CloseDocument(doc);
    }
  });
}

let pending: Promise<PdfiumModule> | undefined;

self.onmessage = async ({ data }: MessageEvent<{ wasm: string; bytes: Uint8Array }>) => {
  try {
    pending ??= loadPdfiumModule(data.wasm);
    const result = inspect((await pending) as AttachmentModule, data.bytes);
    self.postMessage(result, { transfer: result.attachments.map((item) => item.data.buffer) });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};

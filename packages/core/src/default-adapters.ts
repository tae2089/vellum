import { DocxDocumentAdapter } from "./adapters/docx/docx-adapter.js";
import { EmailDocumentAdapter } from "./adapters/email-adapter.js";
import { HwpWasmDocumentAdapter } from "./adapters/hwp-adapter.js";
import { ImageDocumentAdapter } from "./adapters/image-adapter.js";
import { OfficeDocumentAdapter } from "./adapters/office-adapter.js";
import { PdfWasmDocumentAdapter } from "./adapters/pdf-wasm-adapter.js";
import { PptxDocumentAdapter } from "./adapters/pptx/pptx-adapter.js";
import { TiffDocumentAdapter } from "./adapters/tiff-adapter.js";
import { XlsxDocumentAdapter } from "./adapters/xlsx/xlsx-adapter.js";
import type { DocumentAdapter } from "./types.js";

export function createDefaultAdapters(): DocumentAdapter[] {
  return [
    new PdfWasmDocumentAdapter(),
    new HwpWasmDocumentAdapter(),
    new DocxDocumentAdapter(),
    new XlsxDocumentAdapter(),
    new PptxDocumentAdapter(),
    new OfficeDocumentAdapter(),
    new EmailDocumentAdapter(),
    new TiffDocumentAdapter(),
    new ImageDocumentAdapter(),
  ];
}

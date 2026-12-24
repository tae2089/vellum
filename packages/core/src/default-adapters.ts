import { ImageDocumentAdapter } from "./adapters/image-adapter.js";
import { LazyDocumentAdapter } from "./adapters/lazy-adapter.js";
import { PdfWasmDocumentAdapter } from "./adapters/pdf-wasm-adapter.js";
import type { DocumentAdapter } from "./types.js";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const HWPX_MIME = "application/vnd.hancom.hwpx";

function isZipMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)
  );
}

function isOle2Magic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0
  );
}

function isTiffHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  const le = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00;
  const be = bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a;
  return le || be;
}

function isHwpMatch(mimeType: string, fileName: string, bytes: Uint8Array): boolean {
  const lowerMime = mimeType.toLowerCase();
  const lowerName = fileName.toLowerCase();
  if (
    lowerMime === "application/vnd.ms-outlook" ||
    lowerMime === "message/rfc822" ||
    lowerName.endsWith(".msg") ||
    lowerName.endsWith(".eml")
  ) {
    return false;
  }
  if (lowerName.endsWith(".hwpx") || lowerMime.includes("hwpx")) {
    return typeof Worker !== "undefined";
  }
  if (
    lowerName.endsWith(".hwp") ||
    lowerName.endsWith(".hml") ||
    lowerMime.includes("haansofthwp") ||
    lowerMime.includes("x-hwp") ||
    lowerMime.includes("haansofthml")
  ) {
    return true;
  }
  return isOle2Magic(bytes);
}

function isOfficeZipMatch(
  mimeType: string,
  fileName: string,
  bytes: Uint8Array,
  ext: string,
  mimePrefix: string,
): boolean {
  const lowerMime = mimeType.toLowerCase();
  const lowerName = fileName.toLowerCase();
  return (lowerName.endsWith(ext) || lowerMime.startsWith(mimePrefix)) && isZipMagic(bytes);
}

/**
 * Returns default adapters with PDF and standard images eager and all heavier
 * formats (HWP, DOCX, XLSX, PPTX, Office XML, Email, TIFF) lazy-loaded via dynamic `import()`.
 */
export function createDefaultAdapters(): DocumentAdapter[] {
  return [
    new PdfWasmDocumentAdapter(),
    new LazyDocumentAdapter({
      id: "hwp-wasm",
      match: isHwpMatch,
      loadAdapter: async () =>
        new (await import("./adapters/hwp-adapter.js")).HwpWasmDocumentAdapter(),
    }),
    new LazyDocumentAdapter({
      id: "docx-rich",
      match: (m, f, b) => isOfficeZipMatch(m, f, b, ".docx", DOCX_MIME),
      loadAdapter: async () =>
        new (await import("./adapters/docx/docx-adapter.js")).DocxDocumentAdapter(),
    }),
    new LazyDocumentAdapter({
      id: "xlsx-office",
      match: (m, f, b) => isOfficeZipMatch(m, f, b, ".xlsx", XLSX_MIME),
      loadAdapter: async () =>
        new (await import("./adapters/xlsx/xlsx-adapter.js")).XlsxDocumentAdapter(),
    }),
    new LazyDocumentAdapter({
      id: "pptx-office",
      match: (m, f, b) => isOfficeZipMatch(m, f, b, ".pptx", PPTX_MIME),
      loadAdapter: async () =>
        new (await import("./adapters/pptx/pptx-adapter.js")).PptxDocumentAdapter(),
    }),
    new LazyDocumentAdapter({
      id: "office-wasm",
      match: (m, f, b) => {
        const lowerMime = m.toLowerCase();
        const lowerName = f.toLowerCase();
        const matches =
          lowerName.endsWith(".hwpx") ||
          lowerName.endsWith(".docx") ||
          lowerMime.includes("hwpx") ||
          lowerMime.startsWith(HWPX_MIME) ||
          lowerMime.startsWith(DOCX_MIME);
        return matches && isZipMagic(b);
      },
      loadAdapter: async () =>
        new (await import("./adapters/office-adapter.js")).OfficeDocumentAdapter(),
    }),
    new LazyDocumentAdapter({
      id: "email",
      match: (m, f, b) => {
        const lowerMime = m.toLowerCase();
        const lowerName = f.toLowerCase();
        return (
          lowerMime === "message/rfc822" ||
          lowerMime === "application/vnd.ms-outlook" ||
          lowerName.endsWith(".eml") ||
          lowerName.endsWith(".msg") ||
          (isOle2Magic(b) && lowerName.endsWith(".msg"))
        );
      },
      loadAdapter: async () =>
        new (await import("./adapters/email-adapter.js")).EmailDocumentAdapter(),
    }),
    new LazyDocumentAdapter({
      id: "tiff",
      match: (m, f, b) => {
        const lowerMime = m.toLowerCase();
        const lowerName = f.toLowerCase();
        return (
          lowerMime === "image/tiff" ||
          lowerName.endsWith(".tif") ||
          lowerName.endsWith(".tiff") ||
          isTiffHeader(b)
        );
      },
      loadAdapter: async () =>
        new (await import("./adapters/tiff-adapter.js")).TiffDocumentAdapter(),
    }),
    new ImageDocumentAdapter(),
  ];
}

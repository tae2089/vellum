import { isCfbfMagic, sniffCfbfKind } from "./adapters/cfbf-reader.js";
import { ImageDocumentAdapter } from "./adapters/image-adapter.js";
import { LazyDocumentAdapter } from "./adapters/lazy-adapter.js";
import { PdfWasmDocumentAdapter } from "./adapters/pdf-wasm-adapter.js";
import {
  isHmlXmlMagic,
  isZipMagic,
  sniffZipDocumentKind,
  type ZipDocumentKind,
} from "./adapters/zip-format-sniff.js";
import { importBundled, type TrustedTypesPolicyLike } from "./trusted-scripts.js";
import type { DocumentAdapter } from "./types.js";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const HWPX_MIME = "application/vnd.hancom.hwpx";

const GENERIC_ZIP_MIMES = new Set(["", "application/octet-stream", "application/zip"]);

function isTiffHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  const le =
    bytes[0] === 0x49 &&
    bytes[1] === 0x49 &&
    (bytes[2] === 0x2a || bytes[2] === 0x2b) &&
    bytes[3] === 0x00;
  const be =
    bytes[0] === 0x4d &&
    bytes[1] === 0x4d &&
    bytes[2] === 0x00 &&
    (bytes[3] === 0x2a || bytes[3] === 0x2b);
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
  if (
    lowerName.endsWith(".hwpx") ||
    lowerMime.includes("hwpx") ||
    (GENERIC_ZIP_MIMES.has(lowerMime) && sniffZipDocumentKind(bytes) === "hwpx")
  ) {
    return typeof Worker !== "undefined";
  }
  if (
    lowerName.endsWith(".hwp") ||
    lowerName.endsWith(".hml") ||
    lowerMime.includes("haansofthwp") ||
    lowerMime.includes("x-hwp") ||
    lowerMime.includes("haansofthml") ||
    isHmlXmlMagic(bytes)
  ) {
    return true;
  }
  return isCfbfMagic(bytes) && sniffCfbfKind(bytes) === "hwp";
}

function isOfficeZipMatch(
  mimeType: string,
  fileName: string,
  bytes: Uint8Array,
  ext: string,
  mimePrefix: string,
  zipKind: ZipDocumentKind,
): boolean {
  const lowerMime = mimeType.toLowerCase();
  const lowerName = fileName.toLowerCase();
  if (!isZipMagic(bytes)) return false;
  if (lowerName.endsWith(ext) || lowerMime.startsWith(mimePrefix)) return true;
  return GENERIC_ZIP_MIMES.has(lowerMime) && sniffZipDocumentKind(bytes) === zipKind;
}

function bundledAdapter<T>(
  specifier: string,
  load: () => Promise<T>,
  create: (module: T) => DocumentAdapter,
) {
  return async (policy?: TrustedTypesPolicyLike) =>
    create(await importBundled(policy, import.meta.url, specifier, load));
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
      supportsRandomAccess: true,
      match: isHwpMatch,
      loadAdapter: bundledAdapter(
        "./adapters/hwp-adapter.js",
        () => import("./adapters/hwp-adapter.js"),
        ({ HwpWasmDocumentAdapter }) => new HwpWasmDocumentAdapter(),
      ),
    }),
    new LazyDocumentAdapter({
      id: "docx-rich",
      supportsRandomAccess: true,
      match: (m, f, b) => isOfficeZipMatch(m, f, b, ".docx", DOCX_MIME, "docx"),
      loadAdapter: bundledAdapter(
        "./adapters/docx/docx-adapter.js",
        () => import("./adapters/docx/docx-adapter.js"),
        ({ DocxDocumentAdapter }) => new DocxDocumentAdapter(),
      ),
    }),
    new LazyDocumentAdapter({
      id: "xlsx-office",
      supportsRandomAccess: true,
      match: (m, f, b) => isOfficeZipMatch(m, f, b, ".xlsx", XLSX_MIME, "xlsx"),
      loadAdapter: bundledAdapter(
        "./adapters/xlsx/xlsx-adapter.js",
        () => import("./adapters/xlsx/xlsx-adapter.js"),
        ({ XlsxDocumentAdapter }) => new XlsxDocumentAdapter(),
      ),
    }),
    new LazyDocumentAdapter({
      id: "pptx-office",
      supportsRandomAccess: true,
      match: (m, f, b) => isOfficeZipMatch(m, f, b, ".pptx", PPTX_MIME, "pptx"),
      loadAdapter: bundledAdapter(
        "./adapters/pptx/pptx-adapter.js",
        () => import("./adapters/pptx/pptx-adapter.js"),
        ({ PptxDocumentAdapter }) => new PptxDocumentAdapter(),
      ),
    }),
    new LazyDocumentAdapter({
      id: "office-wasm",
      supportsRandomAccess: true,
      match: (m, f, b) => {
        const lowerMime = m.toLowerCase();
        const lowerName = f.toLowerCase();
        const matches =
          lowerName.endsWith(".hwpx") ||
          lowerName.endsWith(".docx") ||
          lowerMime.includes("hwpx") ||
          lowerMime.startsWith(HWPX_MIME) ||
          lowerMime.startsWith(DOCX_MIME) ||
          (GENERIC_ZIP_MIMES.has(lowerMime) &&
            (sniffZipDocumentKind(b) === "hwpx" || sniffZipDocumentKind(b) === "docx"));
        return matches && isZipMagic(b);
      },
      loadAdapter: bundledAdapter(
        "./adapters/office-adapter.js",
        () => import("./adapters/office-adapter.js"),
        ({ OfficeDocumentAdapter }) => new OfficeDocumentAdapter(),
      ),
    }),
    new LazyDocumentAdapter({
      id: "email",
      supportsRandomAccess: true,
      match: (m, f, b) => {
        const lowerMime = m.toLowerCase();
        const lowerName = f.toLowerCase();
        if (
          lowerMime === "message/rfc822" ||
          lowerMime === "application/vnd.ms-outlook" ||
          lowerName.endsWith(".eml") ||
          lowerName.endsWith(".msg")
        ) {
          return true;
        }
        return (
          (!lowerMime || lowerMime === "application/octet-stream") && sniffCfbfKind(b) === "msg"
        );
      },
      loadAdapter: bundledAdapter(
        "./adapters/email-adapter.js",
        () => import("./adapters/email-adapter.js"),
        ({ EmailDocumentAdapter }) => new EmailDocumentAdapter(),
      ),
    }),
    new LazyDocumentAdapter({
      id: "tiff",
      supportsRandomAccess: true,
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
      loadAdapter: bundledAdapter(
        "./adapters/tiff-adapter.js",
        () => import("./adapters/tiff-adapter.js"),
        ({ TiffDocumentAdapter }) => new TiffDocumentAdapter(),
      ),
    }),
    new ImageDocumentAdapter(),
  ];
}

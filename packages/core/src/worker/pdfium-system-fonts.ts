import { documentWarnings, missingPdfFontWarning } from "../document-warnings.js";
import { VellumError } from "../errors.js";
import type { FontIntegrity } from "../fonts/font-integrity.js";
import { type PdfFace, readPdfFace } from "./pdfium-font-data.js";
import { isKoreanFamily, loadPdfiumFonts, type PdfiumFontSet } from "./pdfium-fonts.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { checkedMalloc, withWasmBuffers } from "./wasm-memory.js";

const utf8 = new TextDecoder();
interface FontDiagnostics {
  missing: Set<string>;
  integrityWarning: boolean;
  usedSubstitution: boolean;
}
const diagnosticsByModule = new WeakMap<PdfiumModule, FontDiagnostics>();

/** Keep the previous document's diagnostics when preparing its replacement fails. */
export function withFontWarnings<T>(pdfium: PdfiumModule, open: () => T): T {
  const diagnostics = diagnosticsByModule.get(pdfium);
  if (!diagnostics) return open();
  const { missing, usedSubstitution } = diagnostics;
  diagnostics.missing = new Set();
  diagnostics.usedSubstitution = false;
  try {
    return open();
  } catch (error) {
    diagnostics.missing = missing;
    diagnostics.usedSubstitution = usedSubstitution;
    throw error;
  }
}

export function pdfFontWarnings(pdfium: PdfiumModule): string[] {
  const diagnostics = diagnosticsByModule.get(pdfium);
  if (!diagnostics) return [];
  const warnings = Array.from(diagnostics.missing, missingPdfFontWarning);
  if (diagnostics.integrityWarning) {
    warnings.push(
      diagnostics.usedSubstitution
        ? documentWarnings.fontIntegrityFallback
        : documentWarnings.fontIntegrity,
    );
  }
  return warnings;
}

function requestedName(pdfium: PdfiumModule, ptr: number) {
  const heap = pdfium.HEAPU8;
  if (ptr <= 0 || ptr >= heap.length) return "";
  const bytes = heap.subarray(ptr, ptr + 512);
  const end = bytes.indexOf(0);
  if (end <= 0) return "";
  return utf8
    .decode(bytes.subarray(0, end))
    .replace(/^[A-Z]{6}\+/, "")
    .trim();
}

function copyToHeap(
  pdfium: PdfiumModule,
  bytes: Uint8Array | undefined,
  ptr: number,
  capacity: number,
) {
  if (!bytes?.length) return 0;
  if (ptr > 0 && capacity >= bytes.length) {
    const heap = pdfium.HEAPU8;
    if (ptr + bytes.length > heap.length) return 0;
    heap.set(bytes, ptr);
  }
  return bytes.length;
}

const hangulCharset = 129;
const cjkCharsets = new Set([128, 129, 130, 134, 136]);

function bindMapper(
  pdfium: PdfiumModule,
  catalog: PdfiumFontSet | undefined,
  diagnostics: FontDiagnostics,
  faces: PdfFace[],
) {
  const onSubstitution = () => {
    diagnostics.usedSubstitution = true;
  };
  const lookup = (facePtr: number, charset: number) => {
    const name = requestedName(pdfium, facePtr);
    const isKorean = charset === hangulCharset || charset === 130 || isKoreanFamily(name);
    const allowFallback = isKorean || cjkCharsets.has(charset);
    const font = catalog?.match(name, allowFallback, onSubstitution);
    const handle = font ? faces.findIndex((f) => f.font === font) + 1 : 0;
    const { missing } = diagnostics;
    // Vellum's exports draw this text as images; the font only carries its characters (#2536).
    const drawn = name.endsWith("-VellumText");
    if (!handle && isKorean && name && !drawn && missing.size < 32) missing.add(name);
    return handle;
  };

  const slots: number[] = [];
  const callbacks: number[] = [];
  const add = (fn: (...args: number[]) => number, sig: string) => {
    const index = pdfium.addFunction(fn, sig);
    if (!index)
      throw new VellumError("WASM_LOAD_FAILED", "Failed to register a PDF font callback.");
    callbacks.push(index);
    return index;
  };
  let struct = 0;
  const release = () => {
    if (struct) pdfium._free(struct);
    struct = 0;
    for (const index of callbacks.splice(0)) pdfium.removeFunction(index);
  };
  try {
    // FPDF_SYSFONTINFO v1, wasm32: version followed by eight function pointers.
    // The mapper and all opaque face handles belong to this one dedicated Worker.
    slots.push(1, 0);
    slots.push(
      add((_self, mapper) => {
        if (mapper && pdfium._FPDF_AddInstalledFont) {
          for (const { font, charsets } of faces) {
            withWasmBuffers(pdfium, ({ utf8 }) => {
              const familyPtr = utf8(font.family);
              for (const cs of charsets) {
                pdfium._FPDF_AddInstalledFont?.(mapper, familyPtr, cs);
              }
            });
          }
        }
        return 0;
      }, "vii"),
    );
    slots.push(
      add((_self, _weight, _italic, charset, _pitch, face) => lookup(face, charset), "iiiiiiii"),
    );
    slots.push(add((_self, face) => lookup(face, 0), "iii"));
    slots.push(
      add((_self, handle, tag, ptr, capacity) => {
        const face = faces[handle - 1];
        return copyToHeap(
          pdfium,
          tag ? face?.tables.get(tag >>> 0) : face?.font.bytes,
          ptr,
          capacity,
        );
      }, "iiiiii"),
    );
    slots.push(
      add(
        (_self, handle, ptr, capacity) =>
          copyToHeap(pdfium, faces[handle - 1]?.name, ptr, capacity),
        "iiiii",
      ),
    );
    slots.push(
      add((_self, handle) => {
        const face = faces[handle - 1];
        if (!face) return 0;
        return face.hangul ? hangulCharset : (face.charsets[0] ?? 0);
      }, "iii"),
    );
    slots.push(add(() => 0, "vii"));
    struct = checkedMalloc(pdfium, slots.length * 4, "system font info");
    pdfium.HEAP32.set(slots, struct >> 2);
    pdfium._FPDF_SetSystemFontInfo?.(struct);
    return () => {
      if (!struct) return;
      pdfium._FPDF_SetSystemFontInfo?.(0);
      release();
    };
  } catch (error) {
    release();
    throw error;
  }
}

const DEFAULT_FONT_FETCH_TIMEOUT_MS = 10_000;

export async function installPdfFonts(
  pdfium: PdfiumModule,
  url?: string,
  fontIntegrity?: FontIntegrity,
  fetchTimeoutMs?: number,
) {
  if (!pdfium._FPDF_SetSystemFontInfo || !pdfium.addFunction || !pdfium.removeFunction) return;
  const faces: PdfFace[] = [];
  let catalog: PdfiumFontSet | undefined;
  if (url) {
    // A slow font server should not prevent the document from opening.
    const timeoutMs =
      fetchTimeoutMs !== undefined &&
      Number.isInteger(fetchTimeoutMs) &&
      fetchTimeoutMs > 0 &&
      fetchTimeoutMs <= 2_147_483_647
        ? fetchTimeoutMs
        : DEFAULT_FONT_FETCH_TIMEOUT_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      catalog = await loadPdfiumFonts(
        url,
        (input, init) => fetch(input, { ...init, signal: controller.signal }),
        (font) => {
          const face = readPdfFace(font);
          if (!face) return false;
          faces.push(face);
          return true;
        },
        (font) => faces.some((face) => face.font === font && face.hangul),
        fontIntegrity,
      );
    } finally {
      clearTimeout(timer);
    }
  }
  const diagnostics: FontDiagnostics = {
    missing: new Set(),
    integrityWarning: catalog?.hasIntegrityWarning ?? (!!fontIntegrity && url === ""),
    usedSubstitution: false,
  };
  const unregister = bindMapper(pdfium, catalog, diagnostics, faces);
  diagnosticsByModule.set(pdfium, diagnostics);
  return () => {
    unregister();
    if (diagnosticsByModule.get(pdfium) === diagnostics) diagnosticsByModule.delete(pdfium);
  };
}

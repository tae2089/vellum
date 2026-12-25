import {
  DEFAULT_KOREAN_FONT_PATTERNS,
  type FontManifest,
  type FontManifestEntry,
  parseFontManifest,
} from "../fonts/font-manifest.js";
import { allocUtf8Checked, type WasmHeapModule } from "./wasm-memory.js";

export const MAX_CUSTOM_FONT_BYTES = 32 * 1024 * 1024;
const VIRTUAL_FONT_DIR = "/vellum-fonts";

export interface MountedCustomFont {
  id: string;
  family: string;
  fileName: string;
  bytes: Uint8Array;
}

export interface PdfiumFontHost extends Partial<WasmHeapModule> {
  _free?(ptr: number): void;
  // biome-ignore lint/style/useNamingConvention: Emscripten virtual filesystem API
  FS?: {
    mkdir?(path: string): void;
    writeFile(path: string, data: Uint8Array): void;
    analyzePath?(path: string): { exists: boolean };
  };
  // biome-ignore lint/style/useNamingConvention: PDFium C ABI export
  _FPDF_AddInstalledFont?(mapperPtr: number, facePtr: number, charset: number): void;
}

export interface CustomFontMountResult {
  mountedPaths: string[];
  registeredCount: number;
}

/**
 * Selects Korean/CJK manifest entries matching `DEFAULT_KOREAN_FONT_PATTERNS`
 * or explicitly listed as the manifest fallback font.
 */
export function resolveKoreanFontManifestEntries(manifest: FontManifest): FontManifestEntry[] {
  const targets = new Set(DEFAULT_KOREAN_FONT_PATTERNS.map((p) => p.target.toLowerCase()));
  if (manifest.fallback) targets.add(manifest.fallback.toLowerCase());
  const matched = manifest.fontList.filter(
    (entry) =>
      targets.has(entry.id.toLowerCase()) ||
      targets.has(entry.family.toLowerCase()) ||
      DEFAULT_KOREAN_FONT_PATTERNS.some((p) =>
        p.match.replace(/\*/g, "").toLowerCase()
          ? entry.family.toLowerCase().includes(p.match.replace(/\*/g, "").toLowerCase())
          : false,
      ),
  );
  return matched.length > 0 ? matched : manifest.fontList.slice(0, 2);
}

function sanitizeFontFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "font.ttf";
  return base.replace(/[^a-zA-Z0-9._-]/g, "_");
}

/**
 * Writes custom font binaries into Emscripten's virtual FS (`/vellum-fonts/*`) and,
 * when exported by the PDFium build, registers each face alias via `_FPDF_AddInstalledFont`.
 */
export function mountCustomFontsInPdfium(
  pdfium: PdfiumFontHost,
  fonts: readonly MountedCustomFont[],
  mapperPtr = 0,
): CustomFontMountResult {
  const mountedPaths: string[] = [];
  let registeredCount = 0;

  if (pdfium.FS) {
    try {
      const exists = pdfium.FS.analyzePath?.(VIRTUAL_FONT_DIR)?.exists ?? false;
      if (!exists) pdfium.FS.mkdir?.(VIRTUAL_FONT_DIR);
    } catch {
      // Directory may already exist in reused workers.
    }
  }

  for (const font of fonts) {
    if (font.bytes.byteLength === 0 || font.bytes.byteLength > MAX_CUSTOM_FONT_BYTES) continue;
    const safeName = sanitizeFontFileName(font.fileName);
    const vpath = `${VIRTUAL_FONT_DIR}/${safeName}`;
    if (pdfium.FS) {
      pdfium.FS.writeFile(vpath, font.bytes);
      mountedPaths.push(vpath);
    }
    if (pdfium._FPDF_AddInstalledFont && pdfium._malloc && pdfium.HEAPU8 && pdfium._free) {
      const facePtr = allocUtf8Checked(pdfium as WasmHeapModule, font.family, "pdfium-font-face");
      try {
        // HANGEUL_CHARSET = 129
        pdfium._FPDF_AddInstalledFont(mapperPtr, facePtr, 129);
        registeredCount += 1;
      } finally {
        pdfium._free(facePtr);
      }
    }
  }
  return { mountedPaths, registeredCount };
}

/**
 * Fetches `${customFontUrl}/fonts.json` and downloads matching Korean/CJK font binaries
 * up to `MAX_CUSTOM_FONT_BYTES` per font. Non-fatal when manifest or fonts are unavailable.
 */
export async function preloadCustomFontManifest(
  customFontUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MountedCustomFont[]> {
  const base = customFontUrl.replace(/\/+$/, "");
  if (!base) return [];
  try {
    const manifestRes = await fetchImpl(`${base}/fonts.json`);
    if (!manifestRes.ok) return [];
    const manifest = parseFontManifest(await manifestRes.json());
    const entries = resolveKoreanFontManifestEntries(manifest);
    const out: MountedCustomFont[] = [];
    for (const entry of entries) {
      const fileUrl = `${base}/${entry.file.replace(/^\/+/, "")}`;
      const res = await fetchImpl(fileUrl);
      if (!res.ok) continue;
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_CUSTOM_FONT_BYTES) continue;
      out.push({ id: entry.id, family: entry.family, fileName: entry.file, bytes });
    }
    return out;
  } catch {
    return [];
  }
}

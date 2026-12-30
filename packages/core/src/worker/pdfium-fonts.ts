import { documentWarnings } from "../document-warnings.js";
import type { FontIntegrity } from "../fonts/font-integrity.js";
import { DEFAULT_MAX_FONT_FILE_BYTES, WebFontLoader } from "../fonts/font-loader.js";
import {
  DEFAULT_KOREAN_FONT_PATTERNS,
  type FontManifest,
  type FontManifestEntry,
  inferFontFormat,
  matchFontPattern,
  normalizeFontFamilyName,
  resolveFontMatch,
} from "../fonts/font-manifest.js";
import { allocUtf8Checked, type WasmHeapModule } from "./wasm-memory.js";

export const MAX_CUSTOM_FONT_BYTES = DEFAULT_MAX_FONT_FILE_BYTES;
const korean =
  /^(?:HYSMyeongJo|HYGoThic|HYShinMyeongJo|Malgun|Dotum|Gulim|Batang|Gungsuh|HCR|Nanum|Noto(?:Sans|Serif)(?:CJK)?KR|AppleGothic|AppleMyungjo)|[가-힣]/i;

export function isKoreanFamily(name: string): boolean {
  return korean.test(name.replaceAll(" ", ""));
}

const VIRTUAL_FONT_DIR = "/vellum-fonts";

export interface MountedCustomFont {
  id: string;
  family: string;
  fileName: string;
  bytes: Uint8Array;
  charsets?: readonly number[];
}

export interface PdfiumFontSet {
  fonts: MountedCustomFont[];
  readonly hasIntegrityWarning: boolean;
  /** Returns a member of fonts, or undefined when PDFium should use its own substitution. */
  match(
    face: string,
    allowFallback?: boolean,
    onSubstitution?: () => void,
  ): MountedCustomFont | undefined;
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
 * Selects Korean/CJK entries and explicit manifest substitution targets.
 */
export function resolveKoreanFontManifestEntries(manifest: FontManifest): FontManifestEntry[] {
  const targets = new Set(DEFAULT_KOREAN_FONT_PATTERNS.map((p) => p.target.toLowerCase()));
  for (const pattern of manifest.matchPatterns) {
    if (pattern.type !== "regex") targets.add(pattern.target.toLowerCase());
  }
  if (manifest.fallback) targets.add(manifest.fallback.toLowerCase());
  const matched = manifest.fontList.filter(
    (entry) =>
      targets.has(entry.id.toLowerCase()) ||
      targets.has(entry.family.toLowerCase()) ||
      DEFAULT_KOREAN_FONT_PATTERNS.some((p) => matchFontPattern(entry.family, p)),
  );
  return matched.length > 0 ? matched : manifest.fontList.slice(0, 2);
}

function sanitizeFontFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "font.ttf";
  return base.replace(/[^a-zA-Z0-9._-]/g, "_");
}

function registerFontCharsets(
  pdfium: PdfiumFontHost,
  mapperPtr: number,
  font: MountedCustomFont,
): boolean {
  if (
    !Number.isInteger(mapperPtr) ||
    mapperPtr <= 0 ||
    !pdfium._FPDF_AddInstalledFont ||
    !pdfium._malloc ||
    !pdfium.HEAPU8 ||
    !pdfium._free
  ) {
    return false;
  }
  const facePtr = allocUtf8Checked(pdfium as WasmHeapModule, font.family, "pdfium-font-face");
  try {
    // Default to HANGEUL_CHARSET = 129 when caller does not specify OS/2 charsets.
    const charsets = font.charsets?.length ? font.charsets : [129];
    for (const charset of charsets) {
      pdfium._FPDF_AddInstalledFont(mapperPtr, facePtr, charset);
    }
    return true;
  } finally {
    pdfium._free(facePtr);
  }
}

/**
 * Writes custom font binaries into Emscripten's virtual FS (`/vellum-fonts/*`) and,
 * only with a mapper supplied by PDFium, registers each face via `_FPDF_AddInstalledFont`.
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
    if (registerFontCharsets(pdfium, mapperPtr, font)) registeredCount += 1;
  }
  return { mountedPaths, registeredCount };
}

async function readFonts(
  base: string,
  fetchImpl: typeof fetch | undefined,
  select: (manifest: FontManifest) => FontManifestEntry[],
  fontIntegrity?: FontIntegrity,
) {
  const loader = new WebFontLoader({ fetchImpl, fontIntegrity });
  const manifest: FontManifest = (await loader.loadManifest(base)) ?? {
    fontList: [],
    matchPatterns: [],
  };
  const byUrl = new Map<string, MountedCustomFont>();
  const byEntry = new Map<FontManifestEntry, MountedCustomFont>();
  const entries = select(manifest);
  const rejected = new Set<FontManifestEntry>();
  for (const entry of entries) {
    const warnings: string[] = [];
    const loaded = await loader.loadFontAsset(base, entry, warnings);
    if (warnings.includes(documentWarnings.fontIntegrity)) rejected.add(entry);
    if (!loaded?.asset.bytes.byteLength) continue;
    const { url, asset } = loaded;
    let font = byUrl.get(url);
    if (!font) {
      font = { id: entry.id, family: entry.family, fileName: entry.file, bytes: asset.bytes };
      byUrl.set(url, font);
    }
    byEntry.set(entry, font);
  }
  return { fonts: Array.from(byUrl.values()), byEntry, manifest, entries, rejected };
}

/** Preload selected Korean/CJK entries without installing a browser FontFace. */
export async function preloadCustomFontManifest(
  customFontUrl: string,
  fetchImpl?: typeof fetch,
): Promise<MountedCustomFont[]> {
  const result = await readFonts(customFontUrl, fetchImpl, resolveKoreanFontManifestEntries);
  return result.fonts;
}

/** PDFium calls its mapper synchronously. Prepare the uncompressed faces in the Worker first. */
export async function loadPdfiumFonts(
  customFontUrl: string,
  fetchImpl?: typeof fetch,
  accept?: (font: MountedCustomFont) => boolean,
  supportsHangul?: (font: MountedCustomFont) => boolean,
  fontIntegrity?: FontIntegrity,
): Promise<PdfiumFontSet> {
  const { fonts, byEntry, manifest, entries, rejected } = await readFonts(
    customFontUrl,
    fetchImpl,
    ({ fontList }) =>
      fontList.filter((entry) => {
        const format = entry.format ?? inferFontFormat(entry.file);
        return format === "truetype" || format === "opentype";
      }),
    fontIntegrity,
  );
  const usable = new Set(accept ? fonts.filter(accept) : fonts);
  for (const [entry, font] of byEntry) {
    if (!usable.has(font)) byEntry.delete(entry);
  }
  // Resolve against available entries only so a missing face can use a later match.
  const explicit: FontManifest = {
    fontList: Array.from(byEntry.keys()),
    matchPatterns: [
      ...manifest.matchPatterns.filter((pattern) => pattern.type !== "regex"),
      ...DEFAULT_KOREAN_FONT_PATTERNS,
    ],
  };
  // Older manifests may only name an installed Korean face, with no substitution rule.
  const fontList = Array.from(byEntry)
    .filter(([, font]) => !supportsHangul || supportsHangul(font))
    .map(([entry]) => entry);
  const withFallback = (candidates: FontManifestEntry[]): FontManifest => ({
    ...explicit,
    fontList: candidates,
    fallback: manifest.fallback ?? candidates.find((entry) => isKoreanFamily(entry.family))?.id,
  });
  const koreanFaces = withFallback(fontList);
  const requestedKorean = rejected.size ? withFallback(entries) : undefined;
  return {
    fonts: Array.from(usable),
    hasIntegrityWarning: !!fontIntegrity && (!manifest.fontList.length || !!rejected.size),
    match(face, allowFallback = true, onSubstitution) {
      const family = normalizeFontFamilyName(face)
        .replace(/^[A-Z]{6}\+/, "")
        .replace(/^@/, "");
      const [entry] = resolveFontMatch(family, allowFallback ? koreanFaces : explicit);
      // Only report a substitution if the rejected face was requested by this document.
      if (entry && requestedKorean && onSubstitution) {
        const [requested] = resolveFontMatch(
          family,
          allowFallback ? requestedKorean : { ...explicit, fontList: entries },
        );
        if (requested && rejected.has(requested)) onSubstitution();
      }
      return entry && byEntry.get(entry);
    },
  };
}

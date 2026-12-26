import { redactUrlForError } from "../url-policy.js";
import {
  type FontFormat,
  type FontManifest,
  type FontManifestEntry,
  fontFormatToMimeType,
  inferFontFormat,
  normalizeFontFamilyName,
  parseFontManifest,
  resolveFontMatch,
} from "./font-manifest.js";

export interface LoadedFontAsset {
  entry: FontManifestEntry;
  bytes: Uint8Array;
  mimeType: string;
  format: FontFormat;
}

export interface WebFontLoadResult {
  familyMap: Map<string, string>;
  loadedAssets: LoadedFontAsset[];
  warnings?: string[];
}

export interface WebFontLoaderOptions {
  fetchImpl?: typeof fetch;
  /** Allow font assets from origins different than `baseUrl` (default: `false`, #905). */
  allowCrossOrigin?: boolean;
  /** Max font manifest entries loaded/considered (default: `256`, #905). */
  maxFontEntries?: number;
  /** Max single font file size in bytes (default: `20 MiB`, #905). */
  maxFontFileBytes?: number;
  /** Max total cached font bytes across the loader (default: `64 MiB`, #905). */
  maxTotalCacheBytes?: number;
}

export const DEFAULT_MAX_FONT_FILE_BYTES = 20 * 1024 * 1024;

const GENERIC_FONT_FAMILIES = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-sans-serif",
  "ui-serif",
  "ui-monospace",
  "inherit",
  "initial",
  "unset",
]);

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

function resolveAssetUrl(baseUrl: string, file: string): string {
  if (/^(https?:|data:|blob:)/i.test(file)) return file;
  return `${normalizeBaseUrl(baseUrl)}/${file.replace(/^\/+/, "")}`;
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function addFamilyCandidates(rawValue: string, target: Set<string>): void {
  for (const part of rawValue.split(",")) {
    const cleaned = normalizeFontFamilyName(part);
    if (cleaned && !GENERIC_FONT_FAMILIES.has(cleaned.toLowerCase())) {
      target.add(cleaned);
    }
  }
}

export function extractSvgFontFamilies(svg: string): Set<string> {
  const families = new Set<string>();
  const attrRegex = /\bfont-family\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  let match = attrRegex.exec(svg);
  while (match !== null) {
    addFamilyCandidates(match[1] ?? match[2] ?? "", families);
    match = attrRegex.exec(svg);
  }
  const styleRegex = /\bfont-family\s*:\s*([^;"'}]+)/gi;
  match = styleRegex.exec(svg);
  while (match !== null) {
    addFamilyCandidates(match[1] ?? "", families);
    match = styleRegex.exec(svg);
  }
  return families;
}

const fontFaceCssCache = new WeakMap<Uint8Array, Map<string, string>>();
let fontFaceCssCacheHits = 0;

/** Returns the count of cached `@font-face` CSS hits (for perf/regression testing). */
export function getSvgFontCssCacheHits(): number {
  return fontFaceCssCacheHits;
}

export function buildSvgFontFaceCss(assets: LoadedFontAsset[]): string {
  const rules: string[] = [];
  for (const asset of assets) {
    const weight = asset.entry.weight ?? "400";
    const style = asset.entry.style ?? "normal";
    const key = `${asset.entry.family}|${weight}|${style}|${asset.mimeType}|${asset.format}`;
    let byKey = fontFaceCssCache.get(asset.bytes);
    const cached = byKey?.get(key);
    if (cached !== undefined) {
      fontFaceCssCacheHits += 1;
      rules.push(cached);
      continue;
    }
    const b64 = encodeBase64(asset.bytes);
    const rule = `@font-face{font-family:"${asset.entry.family}";src:url("data:${asset.mimeType};base64,${b64}") format("${asset.format}");font-weight:${weight};font-style:${style};}`;
    if (!byKey) {
      byKey = new Map();
      fontFaceCssCache.set(asset.bytes, byKey);
    }
    byKey.set(key, rule);
    rules.push(rule);
  }
  return rules.join("");
}

function buildFontFamilyReplacement(
  rawList: string,
  lookup: Map<string, string>,
  disableBrowserFallback: boolean,
): string | null {
  let replaced: string | null = null;
  for (const part of rawList.split(",")) {
    const cleaned = normalizeFontFamilyName(part);
    const mapped = lookup.get(cleaned.toLowerCase());
    if (mapped) {
      replaced = mapped;
      break;
    }
  }
  if (!replaced) return null;
  return disableBrowserFallback ? `'${replaced}'` : `'${replaced}', sans-serif`;
}

export function rewriteSvgWithWebFonts(
  svg: string,
  familyMap: Map<string, string>,
  loadedAssets: LoadedFontAsset[],
  disableBrowserFallback: boolean,
): string {
  if (loadedAssets.length === 0) return svg;
  const lookup = new Map<string, string>();
  for (const [source, target] of familyMap.entries()) {
    lookup.set(normalizeFontFamilyName(source).toLowerCase(), target);
  }

  let result = svg.replace(
    /\bfont-family\s*=\s*(?:"([^"]*)"|'([^']*)')/gi,
    (full, dq?: string, sq?: string) => {
      const replacement = buildFontFamilyReplacement(
        dq ?? sq ?? "",
        lookup,
        disableBrowserFallback,
      );
      return replacement ? `font-family="${replacement}"` : full;
    },
  );

  result = result.replace(/\bfont-family\s*:\s*([^;"'}]+)/gi, (full, val: string) => {
    const replacement = buildFontFamilyReplacement(val, lookup, disableBrowserFallback);
    return replacement ? `font-family:${replacement}` : full;
  });

  const css = buildSvgFontFaceCss(loadedAssets);
  if (!css) return result;
  const styleTag = `<style type="text/css"><![CDATA[${css}]]></style>`;
  return result.replace(/<svg\b[^>]*>/i, (openTag) => `${openTag}${styleTag}`);
}

export class WebFontLoader {
  private readonly fetchImpl: typeof fetch | null;
  private readonly allowCrossOrigin: boolean;
  private readonly maxFontEntries: number;
  private readonly maxFontFileBytes: number;
  private readonly maxTotalCacheBytes: number;
  private cachedBytesTotal = 0;
  private readonly manifestCache = new Map<string, FontManifest | null>();
  private readonly assetCache = new Map<string, Uint8Array | null>();
  private readonly registeredKeys = new Set<string>();

  constructor(options: WebFontLoaderOptions = {}) {
    this.fetchImpl =
      options.fetchImpl ?? (typeof fetch === "function" ? globalThis.fetch.bind(globalThis) : null);
    this.allowCrossOrigin = options.allowCrossOrigin ?? false;
    this.maxFontEntries = options.maxFontEntries ?? 256;
    this.maxFontFileBytes = options.maxFontFileBytes ?? DEFAULT_MAX_FONT_FILE_BYTES;
    this.maxTotalCacheBytes = options.maxTotalCacheBytes ?? 64 * 1024 * 1024;
  }

  private isAllowedFontOrigin(baseUrl: string, assetUrl: string): boolean {
    if (this.allowCrossOrigin) return true;
    try {
      const base = new URL(baseUrl, "https://local.invalid");
      const target = new URL(assetUrl, base);
      return target.origin === base.origin;
    } catch {
      return false;
    }
  }

  async loadManifest(baseUrl: string): Promise<FontManifest | null> {
    const normalized = normalizeBaseUrl(baseUrl);
    if (!normalized || !this.fetchImpl) return null;
    if (this.manifestCache.has(normalized)) {
      return this.manifestCache.get(normalized) ?? null;
    }
    try {
      const res = await this.fetchImpl(`${normalized}/fonts.json`);
      if (!res.ok) {
        // Cache only permanent not-found responses; retry on transient 5xx/429/network errors (#581).
        if (res.status === 404 || res.status === 410) {
          this.manifestCache.set(normalized, null);
        }
        return null;
      }
      const rawManifest = parseFontManifest(await res.json());
      const manifest: FontManifest =
        rawManifest.fontList.length > this.maxFontEntries
          ? { ...rawManifest, fontList: rawManifest.fontList.slice(0, this.maxFontEntries) }
          : rawManifest;
      this.manifestCache.set(normalized, manifest);
      return manifest;
    } catch {
      return null;
    }
  }

  private async fetchFontBytes(url: string, warnings: string[]): Promise<Uint8Array | null> {
    if (!this.fetchImpl) return null;
    if (this.assetCache.has(url)) return this.assetCache.get(url) ?? null;
    try {
      const res = await this.fetchImpl(url);
      if (!res.ok) {
        if (res.status === 404 || res.status === 410) {
          this.assetCache.set(url, null);
        }
        return null;
      }
      const declaredLen = Number(res.headers.get("content-length") ?? "0");
      if (Number.isFinite(declaredLen) && declaredLen > this.maxFontFileBytes) {
        warnings.push(`Font skipped (exceeds maxFontFileBytes): ${redactUrlForError(url)}`);
        return null;
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.byteLength > this.maxFontFileBytes) {
        warnings.push(`Font skipped (exceeds maxFontFileBytes): ${redactUrlForError(url)}`);
        return null;
      }
      if (this.cachedBytesTotal + bytes.byteLength > this.maxTotalCacheBytes) {
        warnings.push(`Font skipped (exceeds maxTotalCacheBytes): ${redactUrlForError(url)}`);
        return null;
      }
      this.cachedBytesTotal += bytes.byteLength;
      this.assetCache.set(url, bytes);
      return bytes;
    } catch {
      return null;
    }
  }

  private async registerFontFace(asset: LoadedFontAsset): Promise<void> {
    if (typeof FontFace === "undefined" || typeof document === "undefined" || !document.fonts) {
      return;
    }
    const weight = asset.entry.weight ?? "400";
    const style = asset.entry.style ?? "normal";
    const key = `${asset.entry.family}|${weight}|${style}`;
    if (this.registeredKeys.has(key)) return;
    this.registeredKeys.add(key);
    try {
      const bufferCopy = new Uint8Array(asset.bytes.byteLength);
      bufferCopy.set(asset.bytes);
      const face = new FontFace(asset.entry.family, bufferCopy.buffer, { weight, style });
      const loaded = await face.load();
      document.fonts.add(loaded);
    } catch {
      // Graceful degradation: browser rejects invalid/unsupported font binaries without breaking render
    }
  }

  async loadFontsForDocument(
    requestedFamilies: Iterable<string>,
    baseUrl: string,
  ): Promise<WebFontLoadResult> {
    const familyMap = new Map<string, string>();
    const loadedAssets: LoadedFontAsset[] = [];
    const warnings: string[] = [];
    const manifest = await this.loadManifest(baseUrl);
    if (!manifest) return { familyMap, loadedAssets };

    const seenAssets = new Set<string>();
    const seenRequested = new Set<string>();
    for (const raw of requestedFamilies) {
      const requested = normalizeFontFamilyName(raw);
      if (!requested || seenRequested.has(requested)) continue;
      seenRequested.add(requested);

      const entries = resolveFontMatch(requested, manifest);
      if (entries.length === 0) continue;
      const loadedForFamily = await this.loadEntries(
        entries,
        baseUrl,
        seenAssets,
        loadedAssets,
        warnings,
      );
      if (loadedForFamily.length > 0) {
        familyMap.set(requested, loadedForFamily[0]?.entry.family ?? entries[0]?.family ?? "");
      }
    }
    return { familyMap, loadedAssets, ...(warnings.length > 0 ? { warnings } : {}) };
  }

  /** @internal Fetch an entry under the same limits for Canvas and PDFium, without a FontFace. */
  async loadFontAsset(baseUrl: string, entry: FontManifestEntry, warnings: string[] = []) {
    const url = resolveAssetUrl(baseUrl, entry.file);
    if (!this.isAllowedFontOrigin(baseUrl, url)) {
      warnings.push(`Cross-origin font blocked: ${entry.family}`);
      return null;
    }
    const bytes = await this.fetchFontBytes(url, warnings);
    if (!bytes) return null;
    const format = entry.format ?? inferFontFormat(entry.file);
    const asset: LoadedFontAsset = { entry, bytes, mimeType: fontFormatToMimeType(format), format };
    return { url, asset };
  }

  private async loadEntries(
    entries: FontManifestEntry[],
    baseUrl: string,
    seenAssets: Set<string>,
    loadedAssets: LoadedFontAsset[],
    warnings: string[],
  ): Promise<LoadedFontAsset[]> {
    const result: LoadedFontAsset[] = [];
    for (const entry of entries) {
      const loaded = await this.loadFontAsset(baseUrl, entry, warnings);
      if (!loaded) continue;
      const { url, asset } = loaded;
      await this.registerFontFace(asset);
      result.push(asset);
      if (!seenAssets.has(url)) {
        seenAssets.add(url);
        loadedAssets.push(asset);
      }
    }
    return result;
  }
}

export const defaultWebFontLoader = new WebFontLoader();

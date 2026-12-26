import { documentWarnings } from "../document-warnings.js";
import {
  checkedFontBytes,
  type FontIntegrity,
  fontDigest,
  verifiedFamilyNames,
} from "./font-integrity.js";
import { FontLoad, type FontScope } from "./font-scope.js";

export {
  buildSvgFontFaceCss,
  extractSvgFontFamilies,
  getSvgFontCssCacheHits,
  rewriteSvgWithWebFonts,
} from "./svg-fonts.js";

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
  /** Release this direct caller's browser faces without clearing the loader cache. */
  release?(): void;
}

export interface WebFontLoaderOptions {
  fetchImpl?: typeof fetch;
  /** When supplied, only the listed manifest IDs and their verified bytes are eligible. */
  fontIntegrity?: FontIntegrity;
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

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

function resolveAssetUrl(baseUrl: string, file: string): string {
  if (/^(https?:|data:|blob:)/i.test(file)) return file;
  return `${normalizeBaseUrl(baseUrl)}/${file.replace(/^\/+/, "")}`;
}

function fallbackEntries(manifest: FontManifest) {
  return manifest.fallback
    ? resolveFontMatch(manifest.fallback, {
        fontList: manifest.fontList,
        matchPatterns: [],
      })
    : [];
}

async function chooseFamilies(
  families: Set<string>,
  manifest: FontManifest,
  choose: (entries: FontManifestEntry[]) => Promise<LoadedFontAsset[]>,
  policy: FontIntegrity | undefined,
  warnings: string[],
) {
  const chosen = new Map<string, LoadedFontAsset>();
  for (const requested of families) {
    const entries = resolveFontMatch(requested, manifest);
    let matches = await choose(entries);
    if (policy && matches.length < entries.length) {
      if (!matches.length) matches = await choose(fallbackEntries(manifest));
      warnings.push(
        matches.length ? documentWarnings.fontIntegrityFallback : documentWarnings.fontIntegrity,
      );
    }
    if (matches[0]) chosen.set(requested, matches[0]);
  }

  return chosen;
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
  private readonly fontIntegrity?: FontIntegrity;
  private readonly loads = new Set<FontLoad>();
  private generation = 0;

  /** Drop direct uses and cached downloads. Already open viewers own their registrations. */
  reset(): void {
    this.generation++;
    this.cachedBytesTotal = 0;
    this.assetCache.clear();
    this.manifestCache.clear();
    for (const load of Array.from(this.loads)) load.release();
  }

  constructor(options: WebFontLoaderOptions = {}) {
    this.fontIntegrity = options.fontIntegrity;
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
    const generation = this.generation;
    const normalized = normalizeBaseUrl(baseUrl);
    if (!normalized || !this.fetchImpl) return null;
    if (this.manifestCache.has(normalized)) {
      return this.manifestCache.get(normalized) ?? null;
    }
    try {
      const res = await this.fetchImpl(`${normalized}/fonts.json`);
      if (generation !== this.generation) return null;
      if (!res.ok) {
        // Cache only permanent not-found responses; retry on transient 5xx/429/network errors (#581).
        if (res.status === 404 || res.status === 410) {
          this.manifestCache.set(normalized, null);
        }
        return null;
      }
      const rawManifest = parseFontManifest(await res.json());
      if (generation !== this.generation) return null;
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
      const generation = this.generation;
      const res = await this.fetchImpl(url);
      if (generation !== this.generation) return null;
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
      if (generation !== this.generation) return null;
      const existing = this.assetCache.get(url);
      if (existing) return existing;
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

  async loadFontsForDocument(
    requestedFamilies: Iterable<string>,
    baseUrl: string,
    fontIntegrity: FontIntegrity | undefined = this.fontIntegrity,
    scope?: FontScope,
  ): Promise<WebFontLoadResult> {
    const load = new FontLoad(this.loads, scope);
    try {
      if (!load.active) return { familyMap: new Map(), loadedAssets: [] };
      const families = new Set(Array.from(requestedFamilies, normalizeFontFamilyName));
      const result = await this.loadFamilies(families, baseUrl, fontIntegrity, load);
      if (!load.active && scope && fontIntegrity !== undefined) {
        // Reset may race a still-open adapter. Never fall back to a prior named registration.
        return {
          familyMap: new Map([...families].map((name) => [name, "sans-serif"])),
          loadedAssets: [],
          warnings: [documentWarnings.fontIntegrity],
        };
      }
      return load.finish(result);
    } catch (error) {
      load.release();
      throw error;
    }
  }

  private async loadFamilies(
    families: Set<string>,
    baseUrl: string,
    fontIntegrity: FontIntegrity | undefined,
    load: FontLoad,
  ): Promise<WebFontLoadResult> {
    const policy = fontIntegrity === undefined ? undefined : { ...fontIntegrity };
    const familyMap = new Map<string, string>();
    const loadedAssets: LoadedFontAsset[] = [];
    const warnings: string[] = [];
    // A rejected family may already be registered by the host or an earlier load.
    if (policy) for (const family of families) familyMap.set(family, "sans-serif");
    const manifest = await this.loadManifest(baseUrl);
    if (!manifest || !load.active) {
      return {
        familyMap,
        loadedAssets,
        ...(policy && { warnings: [documentWarnings.fontIntegrity] }),
      };
    }

    const choose = this.entryLoader(baseUrl, policy, warnings, loadedAssets, load);
    const chosen = await chooseFamilies(families, manifest, choose, policy, warnings);
    if (policy) await this.registerVerifiedAssets(loadedAssets, policy, load);
    for (const [requested, asset] of chosen) familyMap.set(requested, asset.entry.family);
    return {
      familyMap,
      loadedAssets,
      ...(warnings.length && { warnings: [...new Set(warnings)] }),
    };
  }

  private async registerVerifiedAssets(
    loadedAssets: LoadedFontAsset[],
    policy: FontIntegrity,
    load: FontLoad,
  ) {
    const aliases = verifiedFamilyNames(loadedAssets, policy);
    for (const asset of loadedAssets) {
      const family = aliases.get(asset.entry.family);
      if (!family) continue;
      asset.entry = { ...asset.entry, family };
      await load.registrations.add(asset);
    }
  }

  private entryLoader(
    baseUrl: string,
    policy: FontIntegrity | undefined,
    warnings: string[],
    loadedAssets: LoadedFontAsset[],
    load: FontLoad,
  ) {
    const checked = new Map<FontManifestEntry, LoadedFontAsset | null>();
    const seen = new Set<string>();
    const prepare = async (entry: FontManifestEntry) => {
      if (!load.active) return null;
      const item = await this.loadFontAsset(baseUrl, entry, policy ? [] : warnings, policy);
      if (!item || !load.active) return null;
      if (!policy) await load.registrations.add(item.asset);
      if (policy || !seen.has(item.url)) {
        seen.add(item.url);
        loadedAssets.push(item.asset);
      }
      return item.asset;
    };
    return async (entries: FontManifestEntry[]) => {
      const result: LoadedFontAsset[] = [];
      for (const entry of entries) {
        if (!checked.has(entry)) checked.set(entry, await prepare(entry));
        const asset = checked.get(entry);
        if (asset) result.push(asset);
      }
      return result;
    };
  }

  /** @internal Fetch under the same limits for Canvas and PDFium, without a FontFace. */
  async loadFontAsset(
    baseUrl: string,
    entry: FontManifestEntry,
    warnings: string[] = [],
    policy: FontIntegrity | undefined = this.fontIntegrity,
  ) {
    const reject = () => {
      if (policy) warnings.push(documentWarnings.fontIntegrity);
      return null;
    };
    const digest = policy && fontDigest(policy, entry.id);
    if (policy && !digest) return reject();
    const url = resolveAssetUrl(baseUrl, entry.file);
    if (!this.isAllowedFontOrigin(baseUrl, url)) {
      warnings.push(`Cross-origin font blocked: ${entry.family}`);
      return reject();
    }
    const generation = this.generation;
    const cached = await this.fetchFontBytes(url, warnings);
    if (!cached) return reject();
    const bytes = digest ? await checkedFontBytes(cached, digest) : cached;
    if (!bytes || generation !== this.generation) return reject();
    const format = entry.format ?? inferFontFormat(entry.file);
    const asset: LoadedFontAsset = { entry, bytes, mimeType: fontFormatToMimeType(format), format };
    return { url, asset };
  }
}

export const defaultWebFontLoader = new WebFontLoader();

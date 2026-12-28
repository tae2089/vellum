import { MAX_RENDER_PIXELS } from "./canvas-limits.js";
import { OfficeBitmapCache } from "./office-bitmap-cache.js";
import {
  computeMediaContentKey,
  DEFAULT_OFFICE_IMAGE_MAX_CONCURRENT_DECODES,
  mapWithConcurrency,
  type OfficeImageBatchResult,
  rememberOfficeBitmapDensity,
  validateOfficeImageBeforeDecode,
} from "./office-image-cache.js";

function isEmfBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 44 &&
    bytes[0] === 0x01 &&
    bytes[1] === 0x00 &&
    bytes[2] === 0x00 &&
    bytes[3] === 0x00 &&
    bytes[40] === 0x20 &&
    bytes[41] === 0x45 &&
    bytes[42] === 0x4d &&
    bytes[43] === 0x46
  );
}

function isWmfBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  const placeable =
    bytes[0] === 0xd7 && bytes[1] === 0xcd && bytes[2] === 0xc6 && bytes[3] === 0x9a;
  const standard = bytes[0] === 0x01 && bytes[1] === 0x00 && bytes[2] === 0x09 && bytes[3] === 0x00;
  return placeable || standard;
}

function hasPngSignature(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  );
}

function sniffRasterMime(bytes: Uint8Array): string | null {
  if (hasPngSignature(bytes)) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return "image/gif";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return "image/bmp";
  return null;
}

/** Detects a browser-renderable image MIME type via magic bytes, returning `null` for EMF/WMF or corrupt data (#1461). */
export function detectOfficeImageMime(mediaPath: string, bytes: Uint8Array): string | null {
  const lower = mediaPath.toLowerCase();
  if (lower.endsWith(".emf") || lower.endsWith(".wmf") || isEmfBytes(bytes) || isWmfBytes(bytes)) {
    return null;
  }
  if (lower.endsWith(".svg")) return "image/svg+xml";
  return sniffRasterMime(bytes);
}

/** Collects human-readable warnings for missing, EMF/WMF, or corrupt referenced Office media. */
export function collectUnrenderableMediaWarnings(
  referencedPaths: Iterable<string>,
  media: Map<string, Uint8Array>,
): string[] {
  const seen = new Set<string>();
  const warnings: string[] = [];
  for (const path of referencedPaths) {
    if (seen.has(path)) continue;
    seen.add(path);
    const bytes = media.get(path);
    if (!bytes) {
      warnings.push(`Missing embedded image: ${path}`);
      continue;
    }
    const lower = path.toLowerCase();
    if (lower.endsWith(".emf") || isEmfBytes(bytes)) {
      warnings.push(`Unsupported EMF image format: ${path}`);
    } else if (lower.endsWith(".wmf") || isWmfBytes(bytes)) {
      warnings.push(`Unsupported WMF image format: ${path}`);
    } else if (!detectOfficeImageMime(path, bytes)) {
      warnings.push(`Corrupt or unsupported image: ${path}`);
    }
  }
  return warnings;
}

export interface DecodeOfficeImageOptions {
  protectedKeys?: ReadonlySet<string>;
  contentKey?: string;
}

interface DecodeOutcome {
  bitmap: ImageBitmap | null;
  error?: string;
  reason?: string;
}

function lookupCachedBitmap(
  mediaPath: string,
  contentKey: string | undefined,
  cache: Map<string, ImageBitmap | null>,
): DecodeOutcome | null {
  if (cache instanceof OfficeBitmapCache) {
    const direct = cache.resolveEntry(mediaPath);
    if (direct.found) {
      if (direct.bitmap) {
        cache.lru.cacheHits += 1;
        return { bitmap: direct.bitmap };
      }
      const reason = cache.getReason(mediaPath);
      return {
        bitmap: null,
        error: `Unrenderable image: ${mediaPath}`,
        ...(reason ? { reason } : {}),
      };
    }
    if (contentKey) {
      const shared = cache.findByContentKey(contentKey);
      if (shared) {
        cache.lru.registerAlias(mediaPath, shared.canonical);
        cache.lru.dedupHits += 1;
        return { bitmap: shared.bitmap };
      }
    }
    return null;
  }
  if (!cache.has(mediaPath)) return null;
  const cached = cache.get(mediaPath) ?? null;
  return cached ? { bitmap: cached } : { bitmap: null, error: `Unrenderable image: ${mediaPath}` };
}

function recordDecodeRejection(
  cache: Map<string, ImageBitmap | null>,
  mediaPath: string,
  reason: string,
  warning: string,
  cacheNull: boolean,
): DecodeOutcome {
  if (cache instanceof OfficeBitmapCache) {
    cache.lru.capRejections += 1;
    cache.lru.setReason(mediaPath, reason);
    cache.lru.recordWarning(warning);
  }
  if (cacheNull) cache.set(mediaPath, null);
  return { bitmap: null, error: warning, reason };
}

function prepareImageForDecode(
  mediaPath: string,
  raw: Uint8Array | undefined,
  cache: Map<string, ImageBitmap | null>,
): { mime: string; bytes: Uint8Array } | DecodeOutcome {
  if (!raw || typeof createImageBitmap === "undefined") {
    cache.set(mediaPath, null);
    return { bitmap: null, error: `Missing image data: ${mediaPath}` };
  }
  const mime = detectOfficeImageMime(mediaPath, raw);
  if (!mime) {
    cache.set(mediaPath, null);
    return { bitmap: null, error: `Unsupported or corrupt image: ${mediaPath}` };
  }
  const maxPixels =
    cache instanceof OfficeBitmapCache ? cache.lru.maxTotalPixels : MAX_RENDER_PIXELS;
  const check = validateOfficeImageBeforeDecode(mediaPath, raw, maxPixels);
  if (!check.ok) {
    return recordDecodeRejection(cache, mediaPath, check.reason, check.warning, true);
  }
  return { mime, bytes: raw };
}

/**
 * Safely validates image header bounds and decodes an Office image into an `ImageBitmap`,
 * enforcing the per-document LRU pixel budget and byte-content deduplication (#1288, #1611).
 */
export async function decodeOfficeImageBitmap(
  mediaPath: string,
  raw: Uint8Array | undefined,
  cache: Map<string, ImageBitmap | null>,
  options?: DecodeOfficeImageOptions,
): Promise<DecodeOutcome> {
  if (OfficeBitmapCache.isDisposed(cache)) return { bitmap: null };
  const contentKey = options?.contentKey ?? (raw ? computeMediaContentKey(raw) : undefined);
  const hit = lookupCachedBitmap(mediaPath, contentKey, cache);
  if (hit) return hit;

  const prep = prepareImageForDecode(mediaPath, raw, cache);
  if (!("mime" in prep)) return prep;

  const lru = cache instanceof OfficeBitmapCache ? cache.lru : null;
  lru?.enterDecode();
  try {
    const copy = new Uint8Array(prep.bytes.byteLength);
    copy.set(prep.bytes);
    const bitmap = await createImageBitmap(new Blob([copy], { type: prep.mime }));
    if (prep.mime === "image/png") rememberOfficeBitmapDensity(bitmap, prep.bytes);
    const stored = OfficeBitmapCache.store(cache, mediaPath, bitmap, {
      ...(contentKey ? { contentKey } : {}),
      ...(options?.protectedKeys ? { protectedKeys: options.protectedKeys } : {}),
    });
    if (!stored && cache instanceof OfficeBitmapCache) {
      const reason = cache.getReason(mediaPath) ?? "memory limit";
      return { bitmap: null, error: `Image memory cap reached: ${mediaPath}`, reason };
    }
    return { bitmap: stored };
  } catch (err) {
    const cached = OfficeBitmapCache.store(cache, mediaPath, null);
    if (cached) return { bitmap: cached };
    const msg = err instanceof Error ? err.message : String(err);
    return { bitmap: null, error: `Failed to decode image ${mediaPath}: ${msg}` };
  } finally {
    lru?.exitDecode();
  }
}

interface PendingImageGroup {
  canonicalPath: string;
  contentKey: string | undefined;
  raw: Uint8Array | undefined;
  aliases: string[];
}

interface BatchPlanState {
  bitmaps: Map<string, ImageBitmap | null>;
  reasons: Map<string, string>;
  warnings: Set<string>;
  protectedKeys: Set<string>;
  pendingByPath: Map<string, PendingImageGroup>;
  pendingByContent: Map<string, PendingImageGroup>;
}

function recordDedupHit(cache: Map<string, ImageBitmap | null>): void {
  if (cache instanceof OfficeBitmapCache) cache.lru.dedupHits += 1;
}

function enqueueBatchPath(
  path: string,
  getBytes: (mediaPath: string) => Uint8Array | undefined,
  cache: Map<string, ImageBitmap | null>,
  state: BatchPlanState,
): void {
  if (state.bitmaps.has(path) || state.pendingByPath.has(path)) {
    recordDedupHit(cache);
    return;
  }
  const raw = getBytes(path);
  const contentKey = raw ? computeMediaContentKey(raw) : undefined;
  const hit = lookupCachedBitmap(path, contentKey, cache);
  if (hit) {
    state.bitmaps.set(path, hit.bitmap);
    if (hit.reason) state.reasons.set(path, hit.reason);
    if (hit.bitmap && cache instanceof OfficeBitmapCache) {
      state.protectedKeys.add(cache.lru.resolveCanonical(path));
    }
    return;
  }
  const sameContent = contentKey ? state.pendingByContent.get(contentKey) : undefined;
  if (sameContent) {
    sameContent.aliases.push(path);
    state.pendingByPath.set(path, sameContent);
    recordDedupHit(cache);
    return;
  }
  const group: PendingImageGroup = { canonicalPath: path, contentKey, raw, aliases: [path] };
  state.pendingByPath.set(path, group);
  if (contentKey) state.pendingByContent.set(contentKey, group);
  state.protectedKeys.add(path);
}

function planImageBatch(
  mediaPaths: readonly string[],
  getBytes: (mediaPath: string) => Uint8Array | undefined,
  cache: Map<string, ImageBitmap | null>,
) {
  const state: BatchPlanState = {
    bitmaps: new Map(),
    reasons: new Map(),
    warnings: new Set(),
    protectedKeys: new Set(),
    pendingByPath: new Map(),
    pendingByContent: new Map(),
  };
  for (const path of mediaPaths) enqueueBatchPath(path, getBytes, cache, state);
  return {
    bitmaps: state.bitmaps,
    reasons: state.reasons,
    warnings: state.warnings,
    pending: [...new Set(state.pendingByPath.values())],
    protectedKeys: state.protectedKeys,
  };
}

/**
 * Decodes all image references on a single Office page with:
 * 1. Repeated-path and identical-byte deduplication (decode once, share bitmap)
 * 2. Pre-decode header size validation (#1288)
 * 3. Bounded concurrent decoding (`maxConcurrentDecodes`, default 4) (#1611)
 * 4. Page-scoped LRU protection so images needed on the current page aren't evicted mid-render.
 */
export async function decodeOfficeImagesBatch(
  mediaPaths: readonly string[],
  getBytes: (mediaPath: string) => Uint8Array | undefined,
  cache: Map<string, ImageBitmap | null>,
): Promise<OfficeImageBatchResult> {
  if (OfficeBitmapCache.isDisposed(cache) || mediaPaths.length === 0) {
    return { bitmaps: new Map(), reasons: new Map(), warnings: [] };
  }
  const plan = planImageBatch(mediaPaths, getBytes, cache);
  const limit =
    cache instanceof OfficeBitmapCache
      ? cache.lru.maxConcurrentDecodes
      : DEFAULT_OFFICE_IMAGE_MAX_CONCURRENT_DECODES;

  await mapWithConcurrency(plan.pending, limit, async (group) => {
    const res = await decodeOfficeImageBitmap(group.canonicalPath, group.raw, cache, {
      ...(group.contentKey ? { contentKey: group.contentKey } : {}),
      protectedKeys: plan.protectedKeys,
    });
    if (res.error && res.reason) plan.warnings.add(res.error);
    for (const alias of group.aliases) {
      plan.bitmaps.set(alias, res.bitmap);
      if (res.reason) plan.reasons.set(alias, res.reason);
      if (res.bitmap && cache instanceof OfficeBitmapCache && alias !== group.canonicalPath) {
        cache.lru.registerAlias(alias, group.canonicalPath);
      }
    }
  });

  if (cache instanceof OfficeBitmapCache) {
    for (const w of cache.getWarnings()) plan.warnings.add(w);
  }
  return { bitmaps: plan.bitmaps, reasons: plan.reasons, warnings: [...plan.warnings] };
}

/** Draws a dashed placeholder box for an unrenderable, missing, or memory-capped Office image. */
export function drawMissingImagePlaceholder(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  mediaPath: string,
  reason?: string,
): void {
  const baseName = mediaPath.split("/").pop() || mediaPath;
  ctx.save();
  ctx.fillStyle = "#f1f5f9";
  ctx.fillRect(x, y, width, height);
  ctx.strokeStyle = reason ? "#d97706" : "#94a3b8";
  ctx.lineWidth = 1;
  if (typeof ctx.setLineDash === "function") ctx.setLineDash([4, 3]);
  ctx.strokeRect(x, y, width, height);
  if (typeof ctx.setLineDash === "function") ctx.setLineDash([]);
  ctx.fillStyle = reason ? "#92400e" : "#475569";
  ctx.font = "400 10px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const label = reason
    ? `[Image unavailable (${reason}): ${baseName}]`
    : `[Image unavailable: ${baseName}]`;
  ctx.fillText(label, x + width / 2, y + height / 2, Math.max(20, width - 8));
  ctx.restore();
}

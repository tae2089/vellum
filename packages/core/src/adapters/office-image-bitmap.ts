import { OfficeBitmapCache } from "./office-bitmap-cache.js";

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

const EXT_EXPECTED_MIME_UNUSED = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"]);

/** Detects a browser-renderable image MIME type via magic bytes, returning `null` for EMF/WMF or corrupt data (#1461). */
export function detectOfficeImageMime(mediaPath: string, bytes: Uint8Array): string | null {
  const lower = mediaPath.toLowerCase();
  if (lower.endsWith(".emf") || lower.endsWith(".wmf") || isEmfBytes(bytes) || isWmfBytes(bytes)) {
    return null;
  }
  if (lower.endsWith(".svg")) return "image/svg+xml";
  const sniffed = sniffRasterMime(bytes);
  if (sniffed) return sniffed;
  void EXT_EXPECTED_MIME_UNUSED;
  return null;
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

/** Safely decodes an Office image into an `ImageBitmap`, caching failures as `null`. */
export async function decodeOfficeImageBitmap(
  mediaPath: string,
  raw: Uint8Array | undefined,
  cache: Map<string, ImageBitmap | null>,
): Promise<{ bitmap: ImageBitmap | null; error?: string }> {
  if (OfficeBitmapCache.isDisposed(cache)) return { bitmap: null };
  if (cache.has(mediaPath)) {
    const cached = cache.get(mediaPath) ?? null;
    return cached
      ? { bitmap: cached }
      : { bitmap: null, error: `Unrenderable image: ${mediaPath}` };
  }
  if (!raw || typeof createImageBitmap === "undefined") {
    cache.set(mediaPath, null);
    return { bitmap: null, error: `Missing image data: ${mediaPath}` };
  }
  const mime = detectOfficeImageMime(mediaPath, raw);
  if (!mime) {
    cache.set(mediaPath, null);
    return { bitmap: null, error: `Unsupported or corrupt image: ${mediaPath}` };
  }
  try {
    const copy = new Uint8Array(raw.byteLength);
    copy.set(raw);
    const bitmap = await createImageBitmap(new Blob([copy], { type: mime }));
    return { bitmap: OfficeBitmapCache.store(cache, mediaPath, bitmap) };
  } catch (err) {
    const cached = OfficeBitmapCache.store(cache, mediaPath, null);
    if (cached) return { bitmap: cached };
    const msg = err instanceof Error ? err.message : String(err);
    return { bitmap: null, error: `Failed to decode image ${mediaPath}: ${msg}` };
  }
}

/** Draws a dashed placeholder box for an unrenderable or missing Office image. */
export function drawMissingImagePlaceholder(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  mediaPath: string,
): void {
  const baseName = mediaPath.split("/").pop() || mediaPath;
  ctx.save();
  ctx.fillStyle = "#f1f5f9";
  ctx.fillRect(x, y, width, height);
  ctx.strokeStyle = "#94a3b8";
  ctx.lineWidth = 1;
  if (typeof ctx.setLineDash === "function") ctx.setLineDash([4, 3]);
  ctx.strokeRect(x, y, width, height);
  if (typeof ctx.setLineDash === "function") ctx.setLineDash([]);
  ctx.fillStyle = "#475569";
  ctx.font = "400 10px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const label = `[Image unavailable: ${baseName}]`;
  ctx.fillText(label, x + width / 2, y + height / 2, Math.max(20, width - 8));
  ctx.restore();
}

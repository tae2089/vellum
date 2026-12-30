export function hasOpaqueCanvasPixels(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
): boolean {
  if (typeof ctx.getImageData !== "function" || width <= 0 || height <= 0) {
    return true;
  }
  const { data } = ctx.getImageData(0, 0, width, height);
  for (let i = 3; i < data.length; i += 4) {
    if ((data[i] ?? 0) > 0) return true;
  }
  return false;
}

/** Maximum raw byte size accepted for uploaded signature images (#1366). */
export const MAX_SIGNATURE_UPLOAD_BYTES = 10 * 1024 * 1024;

const ALLOWED_SIGNATURE_MIMES = new Set(["image/png", "image/jpeg", "image/webp"]);
const ALLOWED_SIGNATURE_EXT_RE = /\.(?:png|jpe?g|webp)$/i;
const BLOCKED_SIGNATURE_EXT_RE = /\.svgz?$/i;

export function hasAllowedRasterMagic(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  // PNG: 89 50 4E 47
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return true;
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true;
  // WebP: RIFF....WEBP
  return (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  );
}

export function isUnsupportedSignatureImage(file: Pick<File, "type" | "name">): boolean {
  const mime = (file.type ?? "").trim().toLowerCase();
  const name = (file.name ?? "").trim();
  if (mime === "image/svg+xml" || BLOCKED_SIGNATURE_EXT_RE.test(name)) return true;
  if (mime) return !ALLOWED_SIGNATURE_MIMES.has(mime);
  return !ALLOWED_SIGNATURE_EXT_RE.test(name);
}

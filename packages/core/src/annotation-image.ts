/**
 * Validates that an annotation signature/stamp image URL is a size-bounded
 * PNG, JPEG, or WebP base64 `data:` URL (no external or same-origin network URLs).
 */
export const MAX_ANNOTATION_IMAGE_DATA_URL_LEN = 2 * 1024 * 1024;

const ALLOWED_IMAGE_DATA_PREFIXES = [
  "data:image/png;base64,",
  "data:image/jpeg;base64,",
  "data:image/webp;base64,",
] as const;

const BASE64_BODY_RE = /^[A-Za-z0-9+/=\s]+$/;

export function isSafeAnnotationImageDataUrl(url: string | null | undefined): url is string {
  if (typeof url !== "string") {
    return false;
  }
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > MAX_ANNOTATION_IMAGE_DATA_URL_LEN) {
    return false;
  }
  const commaIdx = trimmed.indexOf(",");
  if (commaIdx <= 0) {
    return false;
  }
  const headerLower = trimmed.slice(0, commaIdx + 1).toLowerCase();
  if (!ALLOWED_IMAGE_DATA_PREFIXES.some((prefix) => headerLower === prefix)) {
    return false;
  }
  const payload = trimmed.slice(commaIdx + 1);
  if (!payload.trim()) {
    return false;
  }
  return BASE64_BODY_RE.test(payload);
}

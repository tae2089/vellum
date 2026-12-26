import { staticSvg } from "./static-svg.js";
import { isSafeExternalUrl } from "./url-policy.js";

const SAFE_INLINE_IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/i;

/**
 * Allows ONLY inline base64 PNG/JPEG/WebP data URLs for resources embedded inside documents.
 * Blocks external `http(s):`, relative paths, `file:`, `javascript:`, HTML, and SVG data URLs (#1042).
 */
export function isAllowedInlineDocumentResource(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  return SAFE_INLINE_IMAGE_DATA_URL_RE.test(trimmed);
}

/**
 * Returns a static SVG image or an empty string for unsupported XML (#1162).
 * Render as an isolated image. CSS and unknown subtrees are discarded.
 */
export function sanitizeDocumentSvgExternalRefs(svg: string): string {
  return staticSvg(svg, isAllowedInlineDocumentResource);
}

/**
 * Allow only an internal GoTo destination or a supported external URI (#1162).
 */
export function isForbiddenPdfAction(action: { type?: string; url?: string }): boolean {
  if (typeof action?.type !== "string") return true;
  if (action.url !== undefined && typeof action.url !== "string") return true;
  const type = action.type.trim().toLowerCase();
  const url = action.url?.trim() ?? "";
  // PDF GoTo uses an internal destination, independent of external URLs.
  if (type === "goto") return url !== "";
  if (type !== "uri" || !isSafeExternalUrl(url)) return true;
  try {
    const target = new URL(url);
    if (target.protocol === "mailto:" || target.protocol === "tel:") {
      return !target.pathname.trim();
    }
    return !target.hostname;
  } catch {
    return true;
  }
}

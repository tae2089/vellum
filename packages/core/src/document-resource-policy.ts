const SAFE_INLINE_IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/i;
const FORBIDDEN_ACTION_NAMES = new Set(["launch", "submitform", "gotor", "javascript", "uri"]);
const FORBIDDEN_URL_SCHEMES_RE = /^(?:javascript|data|file|vbscript):/i;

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
 * Strips `<script>`, `<foreignObject>`, inline event handlers, and external/relative
 * `href`/`xlink:href`/`src` attributes from SVG strings rendered from documents (#1042).
 */
export function sanitizeDocumentSvgExternalRefs(svg: string): string {
  return svg
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject\b[^>]*>[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(
      /\s+(?:xlink:)?(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi,
      (full, dQuoted?: string, sQuoted?: string) => {
        const val = (dQuoted ?? sQuoted ?? "").trim();
        if (val.startsWith("#") || isAllowedInlineDocumentResource(val)) return full;
        return "";
      },
    );
}

/**
 * Returns `true` when a PDF action type or target URL must be blocked (#1042).
 */
export function isForbiddenPdfAction(action: { type?: string; url?: string }): boolean {
  const type = action.type?.trim().toLowerCase() ?? "";
  if (type && FORBIDDEN_ACTION_NAMES.has(type)) {
    if (type !== "uri") return true;
  }
  const url = action.url?.trim() ?? "";
  if (!url) return false;
  if (FORBIDDEN_URL_SCHEMES_RE.test(url)) return true;
  return false;
}

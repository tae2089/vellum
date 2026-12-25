/** Allowlisted external URL schemes shared by link display and PDF link saving (#554, #903). */
export const ALLOWED_LINK_SCHEMES = ["http:", "https:", "mailto:", "tel:"] as const;

const SAFE_EXTERNAL_URI_RE = /^(?:https?:\/\/|mailto:|tel:)/i;

/** Returns true only when `uri` uses an allowlisted external scheme (`http:`, `https:`, `mailto:`, `tel:`). */
export function isSafeExternalUrl(uri: string): boolean {
  const trimmed = uri.trim();
  if (!trimmed || !SAFE_EXTERNAL_URI_RE.test(trimmed)) return false;
  // Reject ASCII control characters / CR / LF inside URIs.
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

/**
 * Strips query strings, fragments, and embedded credentials from a URL before
 * placing it in error messages, events, or logs (#949).
 */
export function redactUrlForError(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    const withoutHash = trimmed.split("#")[0] ?? "";
    const withoutQuery = withoutHash.split("?")[0] ?? "";
    return withoutQuery.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, "$1");
  }
}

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

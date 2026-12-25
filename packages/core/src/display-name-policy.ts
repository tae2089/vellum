function isBidiOrControlCode(code: number): boolean {
  if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  if (code === 0x061c || code === 0x200e || code === 0x200f) return true;
  return (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069);
}

/**
 * Strips Unicode bidirectional override/isolate controls and ASCII/C1 control characters
 * from untrusted document-supplied names (titles, attachments, bookmarks, downloads) (#1003).
 */
export function sanitizeDisplayName(raw: string, maxLength = 120): string {
  let stripped = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (!isBidiOrControlCode(code)) stripped += raw[i];
  }
  const cleaned = stripped.replace(/\s+/g, " ").trim();
  if (!cleaned) return "document";
  const limit = Math.max(8, Math.floor(maxLength));
  if (cleaned.length <= limit) return cleaned;
  return `${cleaned.slice(0, limit - 1).trimEnd()}…`;
}

/** Splits a sanitized filename into base name and lowercase extension badge (e.g. `".pdf"`) (#1003). */
export function splitFileNameExtension(raw: string): {
  baseName: string;
  extension: string;
  fullName: string;
} {
  const fullName = sanitizeDisplayName(raw);
  const dot = fullName.lastIndexOf(".");
  if (dot <= 0 || dot === fullName.length - 1) {
    return { baseName: fullName, extension: "", fullName };
  }
  return {
    baseName: fullName.slice(0, dot),
    extension: fullName.slice(dot).toLowerCase(),
    fullName,
  };
}

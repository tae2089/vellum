export const DEFAULT_DISPLAY_NAME_MAX_LENGTH = 120;

function isBidiOrControlCode(code: number): boolean {
  if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  if (code === 0x061c || code === 0x200e || code === 0x200f) return true;
  return (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069);
}

function cleanName(raw: string): string {
  let stripped = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (!isBidiOrControlCode(code)) stripped += raw[i];
  }
  return stripped.replace(/\s+/g, " ").trim() || "document";
}

function shorten(cleaned: string, limit: number): string {
  if (cleaned.length <= limit) return cleaned;
  let end = limit - 1;
  // Keep the UTF-16 length budget without splitting a surrogate pair.
  const last = cleaned.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return `${cleaned.slice(0, end).trimEnd()}…`;
}

/**
 * Strips Unicode bidirectional override/isolate controls and ASCII/C1 control characters
 * from untrusted document-supplied names (titles, attachments, bookmarks, downloads) (#1003).
 */
export function sanitizeDisplayName(
  raw: string,
  maxLength = DEFAULT_DISPLAY_NAME_MAX_LENGTH,
): string {
  return shorten(cleanName(raw), Math.max(8, Math.floor(maxLength)));
}

/** Keep the original suffix for downloads and a lowercase badge for the list (#1003, #1372). */
export function splitFileNameExtension(raw: string): {
  baseName: string;
  extension: string;
  fullName: string;
} {
  const cleaned = cleanName(raw);
  const dot = cleaned.lastIndexOf(".");
  const suffix = dot > 0 ? cleaned.slice(dot) : "";
  if (!/^\.[\p{L}\p{N}][\p{L}\p{M}\p{N}_+-]{0,15}$/u.test(suffix)) {
    const fullName = shorten(cleaned, DEFAULT_DISPLAY_NAME_MAX_LENGTH);
    return { baseName: fullName, extension: "", fullName };
  }
  const baseName = shorten(cleaned.slice(0, dot), DEFAULT_DISPLAY_NAME_MAX_LENGTH - suffix.length);
  return { baseName, extension: suffix.toLowerCase(), fullName: baseName + suffix };
}

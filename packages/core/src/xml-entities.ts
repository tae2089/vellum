/** Escapes a double-quoted XML attribute, preserving whitespace during XML normalization. */
export function escapeXmlAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\t", "&#x9;")
    .replaceAll("\r", "&#xD;")
    .replaceAll("\n", "&#xA;");
}

const NAMED_XML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/**
 * Maximum body length (characters between `&` and `;`) inspected for an XML
 * character reference (#1282). Covers predefined entities, `&#1114111;`,
 * `&#x10FFFF;`, and zero-padded numeric references up to 11 digits.
 */
export const MAX_XML_ENTITY_LENGTH = 12;

export interface XmlEntityDecodeStats {
  /** Total character probes performed during decoding (deterministic linearity metric). */
  scannedChars: number;
  /** Number of valid character references decoded. */
  decodedCount: number;
}

/**
 * Validates a Unicode code point for XML 1.0 text content.
 * Returns the replacement character (`U+FFFD`) for out-of-range values,
 * unpaired UTF-16 surrogates, non-characters `U+FFFE`/`U+FFFF`, and
 * XML-illegal control characters (#990).
 */
export function decodeXmlNumericEntity(codePoint: number): string {
  if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff) {
    return "\uFFFD";
  }
  if (codePoint >= 0xd800 && codePoint <= 0xdfff) {
    return "\uFFFD";
  }
  if (codePoint === 0xfffe || codePoint === 0xffff) {
    return "\uFFFD";
  }
  if (codePoint < 0x20 && codePoint !== 0x09 && codePoint !== 0x0a && codePoint !== 0x0d) {
    return "\uFFFD";
  }
  return String.fromCodePoint(codePoint);
}

function isAsciiDigits(text: string, start: number): boolean {
  if (start >= text.length) return false;
  for (let i = start; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 48 || code > 57) return false;
  }
  return true;
}

function isAsciiHexDigits(text: string, start: number): boolean {
  if (start >= text.length) return false;
  for (let i = start; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    const isDigit = code >= 48 && code <= 57;
    const isUpper = code >= 65 && code <= 70;
    const isLower = code >= 97 && code <= 102;
    if (!isDigit && !isUpper && !isLower) return false;
  }
  return true;
}

function parseEntityBody(entity: string): string | null {
  if (entity.startsWith("#x") || entity.startsWith("#X")) {
    return isAsciiHexDigits(entity, 2)
      ? decodeXmlNumericEntity(Number.parseInt(entity.slice(2), 16))
      : null;
  }
  if (entity.startsWith("#")) {
    return isAsciiDigits(entity, 1)
      ? decodeXmlNumericEntity(Number.parseInt(entity.slice(1), 10))
      : null;
  }
  return Object.hasOwn(NAMED_XML_ENTITIES, entity) ? (NAMED_XML_ENTITIES[entity] ?? null) : null;
}

function findEntityEndBounded(raw: string, afterAmp: number): { semi: number; probed: number } {
  const limit = Math.min(raw.length, afterAmp + MAX_XML_ENTITY_LENGTH + 1);
  for (let i = afterAmp; i < limit; i += 1) {
    const code = raw.charCodeAt(i);
    if (code === 59 /* ; */) {
      return {
        semi: i > afterAmp && i - afterAmp <= MAX_XML_ENTITY_LENGTH ? i : -1,
        probed: i - afterAmp + 1,
      };
    }
    if (code === 38 /* & */) {
      return { semi: -1, probed: i - afterAmp + 1 };
    }
  }
  return { semi: -1, probed: limit - afterAmp };
}

/**
 * Decodes named (`&lt;`, `&gt;`, `&quot;`, `&apos;`, `&amp;`) and numeric
 * (`&#123;`, `&#x7B;`) XML character references in a single O(n) pass with a
 * bounded end-of-entity search window and returns deterministic scan stats (#1282).
 */
export function decodeXmlEntitiesWithStats(raw: string): {
  text: string;
  stats: XmlEntityDecodeStats;
} {
  const stats: XmlEntityDecodeStats = { scannedChars: 0, decodedCount: 0 };
  const text = decodeXmlEntitiesCore(raw, stats);
  return { text, stats };
}

/**
 * Decodes named (`&lt;`, `&gt;`, `&quot;`, `&apos;`, `&amp;`) and numeric
 * (`&#123;`, `&#x7B;`) XML character references in a single O(n) pass with a
 * bounded end-of-entity search window (#990, #1282).
 *
 * Shared by both Office adapters and XFDF processing so decoding rules never diverge.
 */
export function decodeXmlEntities(raw: string): string {
  return decodeXmlEntitiesCore(raw);
}

type XmlEntityVisitor = (sourceEnd: number, decodedEnd: number) => void;

/** Decodes XML entities and reports each entity's exclusive source and decoded offsets. */
export function decodeXmlEntitiesWithOffsets(raw: string, onEntity: XmlEntityVisitor): string {
  return decodeXmlEntitiesCore(raw, undefined, onEntity);
}

function decodeXmlEntitiesCore(
  raw: string,
  stats?: XmlEntityDecodeStats,
  onEntity?: XmlEntityVisitor,
): string {
  const firstAmp = raw.indexOf("&");
  if (firstAmp < 0) {
    if (stats) stats.scannedChars += raw.length;
    return raw;
  }

  let out = "";
  let cursor = 0;
  let amp = firstAmp;
  while (amp >= 0) {
    out += raw.slice(cursor, amp);
    if (stats) stats.scannedChars += amp - cursor + 1;

    const { semi, probed } = findEntityEndBounded(raw, amp + 1);
    if (stats) stats.scannedChars += probed;

    if (semi >= 0) {
      const decoded = parseEntityBody(raw.slice(amp + 1, semi));
      if (decoded !== null) {
        onEntity?.(semi + 1, out.length + decoded.length);
        out += decoded;
        if (stats) stats.decodedCount += 1;
        cursor = semi + 1;
        amp = raw.indexOf("&", cursor);
        continue;
      }
    }

    out += "&";
    cursor = amp + 1;
    amp = raw.indexOf("&", cursor);
  }
  out += raw.slice(cursor);
  if (stats) stats.scannedChars += raw.length - cursor;
  return out;
}

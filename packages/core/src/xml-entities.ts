const NAMED_XML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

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

/**
 * Decodes named (`&lt;`, `&gt;`, `&quot;`, `&apos;`, `&amp;`) and numeric
 * (`&#123;`, `&#x7B;`) XML character references safely without throwing (#990).
 */
export function decodeXmlEntities(raw: string): string {
  return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      return decodeXmlNumericEntity(Number.parseInt(entity.slice(2), 16));
    }
    if (entity.startsWith("#")) {
      return decodeXmlNumericEntity(Number.parseInt(entity.slice(1), 10));
    }
    return NAMED_XML_ENTITIES[entity] ?? full;
  });
}

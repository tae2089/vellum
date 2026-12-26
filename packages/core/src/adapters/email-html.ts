const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  copy: "©",
  reg: "®",
  trade: "™",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  middot: "·",
  bull: "•",
  euro: "€",
  pound: "£",
  yen: "¥",
  cent: "¢",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
  larr: "←",
  rarr: "→",
  uarr: "↑",
  darr: "↓",
  times: "×",
  divide: "÷",
  plusmn: "±",
  deg: "°",
  sect: "§",
  para: "¶",
  ne: "≠",
  le: "≤",
  ge: "≥",
  infin: "∞",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  shy: "",
};

export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isInteger(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full;
    }
    if (entity.startsWith("#")) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isInteger(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? full;
  });
}

const INLINE_TAG_RE =
  /<\/?(?:a|abbr|b|bdi|bdo|big|cite|code|del|dfn|em|font|i|ins|kbd|mark|q|s|samp|small|span|strike|strong|sub|sup|time|tt|u|var)\b[^>]*>/gi;

/**
 * Converts HTML email body into readable plain text, preserving `<pre>` whitespace/newlines,
 * stripping inline formatting tags without inserting spaces, and decoding entities (#928, #1477).
 */
export function stripHtmlToText(html: string): string {
  const preBlocks: string[] = [];
  const withPlaceholders = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_m, inner: string) => {
      const idx = preBlocks.length;
      const text = decodeHtmlEntities(inner.replace(/<[^>]+>/g, "").replace(/\r\n/g, "\n"));
      preBlocks.push(text.replace(/^\n+|\n+$/g, ""));
      return `<br>\uE000PRE${idx}\uE001<br>`;
    });
  const cleaned = withPlaceholders
    .replace(/\r?\n/g, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, "\n")
    .replace(INLINE_TAG_RE, "")
    .replace(/<[^>]+>/g, " ");
  const decoded = decodeHtmlEntities(cleaned)
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (preBlocks.length === 0) return decoded;
  return decoded.replace(/\uE000PRE(\d+)\uE001/g, (_m, idxStr: string) => {
    return preBlocks[Number.parseInt(idxStr, 10)] ?? "";
  });
}

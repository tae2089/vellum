const ENTITY_MAP: Record<string, string> = {
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  amp: "&",
};

// Strips XML 1.0 disallowed control chars; converts vertical tab (\v) to \n (#929).
export function sanitizeXmlText(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 0x0b) {
      out += "\n";
      continue;
    }
    if (
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0d ||
      (code >= 0x20 && code <= 0xd7ff) ||
      (code >= 0xe000 && code <= 0xfffd)
    ) {
      out += value[i] ?? "";
    }
  }
  return out;
}

/** Shared XML 1.0 text escaper with control-character sanitization (#929). */
export function escapeXml(value: string): string {
  return sanitizeXmlText(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/**
 * Single-pass XML entity decoder supporting numeric character references (`&#x...;`, `&#...;`)
 * without double-unescaping literal entity text like `&amp;#xD55C;` (#938).
 */
export function decodeXml(value: string): string {
  return value.replace(
    /&(#x[0-9a-fA-F]+|#[0-9]+|lt|gt|quot|apos|amp);/g,
    (full, entity: string) => {
      if (entity.startsWith("#x")) {
        const cp = Number.parseInt(entity.slice(2), 16);
        return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
      }
      if (entity.startsWith("#")) {
        const cp = Number.parseInt(entity.slice(1), 10);
        return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
      }
      return ENTITY_MAP[entity] ?? full;
    },
  );
}

/**
 * Extracts XML text preserving `<![CDATA[...]]>` verbatim without stripping tags or
 * decoding entities inside CDATA sections (#1569).
 */
export function decodeXmlTextWithCdata(xml: string): string {
  if (!xml.includes("<![CDATA[")) {
    return decodeXml(xml.replace(/<[^>]+>/g, ""));
  }
  const parts: string[] = [];
  let cursor = 0;
  while (cursor < xml.length) {
    const start = xml.indexOf("<![CDATA[", cursor);
    if (start < 0) {
      parts.push(decodeXml(xml.slice(cursor).replace(/<[^>]+>/g, "")));
      break;
    }
    if (start > cursor) {
      parts.push(decodeXml(xml.slice(cursor, start).replace(/<[^>]+>/g, "")));
    }
    const end = xml.indexOf("]]>", start + 9);
    if (end < 0) {
      parts.push(xml.slice(start + 9));
      break;
    }
    parts.push(xml.slice(start + 9, end));
    cursor = end + 3;
  }
  return parts.join("");
}

/** Encodes plain text into XML runs content converting `\t` to `<w:tab/>` and `\n` to `<w:br/>` (#925). */
export function encodeTextWithTabsAndBreaks(text: string): string {
  const safe = sanitizeXmlText(text);
  const parts: string[] = [];
  let buf = "";
  const flush = () => {
    if (buf.length === 0) return;
    const spaceAttr = /^\s|\s$/.test(buf) ? ' xml:space="preserve"' : "";
    parts.push(`<w:t${spaceAttr}>${escapeXml(buf)}</w:t>`);
    buf = "";
  };
  for (let i = 0; i < safe.length; i++) {
    const ch = safe[i];
    if (ch === "\t") {
      flush();
      parts.push("<w:tab/>");
    } else if (ch === "\n") {
      flush();
      parts.push("<w:br/>");
    } else if (ch !== "\r") {
      buf += ch ?? "";
    }
  }
  flush();
  return parts.length > 0 ? parts.join("") : "<w:t></w:t>";
}

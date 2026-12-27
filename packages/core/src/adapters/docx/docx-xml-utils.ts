import { decodeXmlEntities } from "../../xml-entities.js";

// Strips XML 1.0 disallowed control chars and lone surrogates; preserves U+10000+ pairs (#929, #1516).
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
      continue;
    }
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += value.slice(i, i + 2);
        i += 1;
      }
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
 * Single-pass XML entity decoder shared with XFDF and all Office adapters (#938, #1282).
 */
export function decodeXml(value: string): string {
  return decodeXmlEntities(value);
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

import { decodeRawLatin1 } from "../pdf-raw-latin1.js";

const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

export interface ParsedEmailAttachment {
  filename: string;
  contentType: string;
  size: number;
}

export interface ParsedEmail {
  format: "eml" | "msg";
  subject: string;
  from: string;
  to: string;
  date: string;
  bodyText: string;
  attachments: ParsedEmailAttachment[];
}

const CHARSET_ALIASES: Record<string, string> = {
  "ks_c_5601-1987": "euc-kr",
  "ks_c_5601-1989": "euc-kr",
  ksc5601: "euc-kr",
  cp949: "euc-kr",
  uhc: "euc-kr",
  "x-mac-korean": "euc-kr",
  latin1: "iso-8859-1",
  "us-ascii": "utf-8",
  ascii: "utf-8",
};

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  copy: "©",
  mdash: "—",
  ndash: "–",
  hellip: "…",
};

const MAX_MIME_DEPTH = 10;

export function decodeBytesWithCharset(bytes: Uint8Array, charset?: string): string {
  const raw = (charset ?? "utf-8").trim().toLowerCase();
  const mapped = CHARSET_ALIASES[raw] ?? raw;
  try {
    return new TextDecoder(mapped, { fatal: false }).decode(bytes);
  } catch {
    return utf8Decoder.decode(bytes);
  }
}

function decodeBase64Bytes(raw: string): Uint8Array {
  const cleaned = raw.replace(/\s+/g, "");
  const bin = atob(cleaned);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function decodeQuotedPrintableBytes(raw: string): Uint8Array {
  const unfolded = raw.replace(/=\r?\n/g, "");
  const out: number[] = [];
  for (let i = 0; i < unfolded.length; i++) {
    const ch = unfolded[i];
    if (ch === "=" && i + 2 < unfolded.length) {
      const hex = unfolded.slice(i + 1, i + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        out.push(Number.parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    out.push(unfolded.charCodeAt(i) & 0xff);
  }
  return new Uint8Array(out);
}

function decodeRfc2047Word(value: string): string {
  const collapsed = value.replace(/\?=\s+=\?/g, "?==?");
  return collapsed.replace(
    /=\?([^?]+)\?([BbQq])\?([^?]+)\?=/g,
    (_full, charset, encoding, payload) => {
      try {
        const bytes =
          String(encoding).toUpperCase() === "B"
            ? decodeBase64Bytes(String(payload))
            : decodeQuotedPrintableBytes(String(payload).replaceAll("_", " "));
        return decodeBytesWithCharset(bytes, String(charset));
      } catch {
        return String(payload);
      }
    },
  );
}

function parseHeaders(headerBlock: string): Map<string, string> {
  const unfolded = headerBlock.replace(/\r?\n[ \t]+/g, " ");
  const map = new Map<string, string>();
  for (const line of unfolded.split(/\r?\n/)) {
    const sep = line.indexOf(":");
    if (sep <= 0) continue;
    const key = line.slice(0, sep).trim().toLowerCase();
    const rawVal = line.slice(sep + 1).trim();
    const decodedUtf8 = hasHighByte(rawVal) ? utf8Decoder.decode(latin1ToBytes(rawVal)) : rawVal;
    const val = decodeRfc2047Word(decodedUtf8);
    map.set(key, val);
  }
  return map;
}

function hasHighByte(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) >= 0x80) return true;
  }
  return false;
}

function splitHeaderAndBody(raw: string): [string, string] {
  const crlfIdx = raw.indexOf("\r\n\r\n");
  if (crlfIdx >= 0) return [raw.slice(0, crlfIdx), raw.slice(crlfIdx + 4)];
  const lfIdx = raw.indexOf("\n\n");
  if (lfIdx >= 0) return [raw.slice(0, lfIdx), raw.slice(lfIdx + 2)];
  return [raw, ""];
}

function decodePartBody(body: string, transferEncoding: string): Uint8Array {
  const enc = transferEncoding.toLowerCase();
  if (enc.includes("base64")) {
    try {
      return decodeBase64Bytes(body);
    } catch {
      return latin1ToBytes(body);
    }
  }
  if (enc.includes("quoted-printable")) {
    return decodeQuotedPrintableBytes(body);
  }
  return latin1ToBytes(body);
}

function latin1ToBytes(raw: string): Uint8Array {
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i) & 0xff;
  return out;
}

function extractCharset(contentType: string): string | undefined {
  const match = /charset="?([^";\s]+)"?/i.exec(contentType);
  return match?.[1]?.trim();
}

function extractBoundary(contentType: string): string | undefined {
  const match = /boundary="?([^";\s]+)"?/i.exec(contentType);
  return match?.[1]?.trim();
}

function extractFilename(headers: Map<string, string>): string | undefined {
  const disp = headers.get("content-disposition") ?? "";
  const ct = headers.get("content-type") ?? "";
  const match =
    /filename="([^"]+)"/i.exec(disp) ??
    /filename=([^\s;]+)/i.exec(disp) ??
    /name="([^"]+)"/i.exec(ct);
  return match?.[1] ? decodeRfc2047Word(match[1]) : undefined;
}

function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    if (entity.startsWith("#")) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? full;
  });
}

/** Converts HTML email body into readable plain text, removing CSS/scripts and decoding entities. */
export function stripHtmlToText(html: string): string {
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  const decoded = decodeHtmlEntities(cleaned);
  return decoded
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function parseMimeNode(
  headers: Map<string, string>,
  rawBody: string,
  attachments: ParsedEmailAttachment[],
  textParts: string[],
  htmlParts: string[],
  depth: number,
): void {
  if (depth > MAX_MIME_DEPTH) return;
  const ct = headers.get("content-type") ?? "text/plain";
  const lowerCt = ct.toLowerCase();
  const boundary = extractBoundary(ct);
  if (lowerCt.startsWith("multipart/") && boundary) {
    const chunks = rawBody.split(`--${boundary}`).slice(1);
    for (const chunk of chunks) {
      if (chunk.startsWith("--")) break;
      const trimmed = chunk.replace(/^\r?\n/, "");
      const [subRawHeaders, subRawBody] = splitHeaderAndBody(trimmed);
      parseMimeNode(
        parseHeaders(subRawHeaders),
        subRawBody.trimEnd(),
        attachments,
        textParts,
        htmlParts,
        depth + 1,
      );
    }
    return;
  }

  const te = headers.get("content-transfer-encoding") ?? "";
  const disp = (headers.get("content-disposition") ?? "").toLowerCase();
  const decodedBytes = decodePartBody(rawBody, te);
  const filename = extractFilename(headers);
  if (disp.includes("attachment") || (filename && !lowerCt.startsWith("text/"))) {
    attachments.push({
      filename: filename ?? "attachment.bin",
      contentType: ct.split(";")[0]?.trim() || "application/octet-stream",
      size: decodedBytes.byteLength,
    });
    return;
  }

  const charset = extractCharset(ct);
  if (lowerCt.startsWith("text/plain")) {
    textParts.push(decodeBytesWithCharset(decodedBytes, charset));
  } else if (lowerCt.startsWith("text/html")) {
    htmlParts.push(stripHtmlToText(decodeBytesWithCharset(decodedBytes, charset)));
  }
}

export function isCfbfMsgMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0 &&
    bytes[4] === 0xa1 &&
    bytes[5] === 0xb1 &&
    bytes[6] === 0x1a &&
    bytes[7] === 0xe1
  );
}

/** Parses RFC 5322 `.eml` MIME emails (nested multipart, charsets, HTML cleanup) or `.msg` stub. */
export function parseEmailBytes(bytes: Uint8Array, fileName = "message.eml"): ParsedEmail {
  if (isCfbfMsgMagic(bytes) || fileName.toLowerCase().endsWith(".msg")) {
    return {
      format: "msg",
      subject: fileName,
      from: "(Outlook MSG CFBF container)",
      to: "",
      date: "",
      bodyText: "Outlook .msg binary container detected. Convert to .eml for full MIME rendering.",
      attachments: [],
    };
  }

  const rawLatin1 = decodeRawLatin1(bytes);
  const [headerBlock, bodyBlock] = splitHeaderAndBody(rawLatin1);
  const headers = parseHeaders(headerBlock);
  const attachments: ParsedEmailAttachment[] = [];
  const textParts: string[] = [];
  const htmlParts: string[] = [];
  parseMimeNode(headers, bodyBlock, attachments, textParts, htmlParts, 0);
  const bodyText = (textParts.length > 0 ? textParts : htmlParts).join("\n\n").trim();

  return {
    format: "eml",
    subject: headers.get("subject") || fileName,
    from: headers.get("from") ?? "",
    to: headers.get("to") ?? "",
    date: headers.get("date") ?? "",
    bodyText,
    attachments,
  };
}

function charDisplayWidth(ch: string): number {
  const code = ch.codePointAt(0) ?? 0;
  return code >= 0x1100 ? 1.8 : 1;
}

function measureDisplayWidth(text: string): number {
  let total = 0;
  for (const ch of text) total += charDisplayWidth(ch);
  return total;
}

function flushWrappedSegment(
  current: string,
  ch: string,
  lastBreakIdx: number,
  out: string[],
): string {
  if (lastBreakIdx > Math.floor(current.length * 0.4)) {
    out.push(current.slice(0, lastBreakIdx).trimEnd());
    return current.slice(lastBreakIdx + 1) + ch;
  }
  out.push(current);
  return ch === " " ? "" : ch;
}

/** Wraps a single line into multiple lines keeping CJK/ASCII visual width within `maxUnits`. */
export function wrapEmailLine(line: string, maxUnits = 74): string[] {
  if (line.length === 0) return [""];
  const out: string[] = [];
  let current = "";
  let width = 0;
  let lastBreakIdx = -1;
  for (const ch of line) {
    const cw = charDisplayWidth(ch);
    if (ch === " " || ch === "\t") lastBreakIdx = current.length;
    if (width + cw > maxUnits && current.length > 0) {
      current = flushWrappedSegment(current, ch, lastBreakIdx, out);
      width = measureDisplayWidth(current);
      lastBreakIdx = -1;
    } else {
      current += ch;
      width += cw;
    }
  }
  if (current.length > 0 || out.length === 0) out.push(current);
  return out;
}

export function paginateEmailLines(email: ParsedEmail, linesPerPage: number): string[][] {
  const headerLines = [
    `Subject: ${email.subject}`,
    ...(email.from ? [`From: ${email.from}`] : []),
    ...(email.to ? [`To: ${email.to}`] : []),
    ...(email.date ? [`Date: ${email.date}`] : []),
    ...(email.attachments.length > 0
      ? [`Attachments: ${email.attachments.map((a) => `${a.filename} (${a.size} B)`).join(", ")}`]
      : []),
    "---",
  ];
  const wrapped: string[] = [];
  for (const line of [...headerLines, ...email.bodyText.split(/\r?\n/)]) {
    wrapped.push(...wrapEmailLine(line));
  }
  const pages: string[][] = [];
  for (let i = 0; i < wrapped.length; i += linesPerPage) {
    pages.push(wrapped.slice(i, i + linesPerPage));
  }
  return pages.length > 0 ? pages : [[email.subject]];
}

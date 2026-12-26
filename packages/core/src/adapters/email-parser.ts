import { decodeRawLatin1 } from "../pdf-raw-latin1.js";
import { isCfbfMagic } from "./cfbf-reader.js";
import { stripHtmlToText } from "./email-html.js";
import {
  decodeBase64Bytes,
  decodeBytesWithCharset,
  decodeHeaderValueWithCharset,
  decodeQuotedPrintableBytes,
  decodeRfc2047Word,
  extractRfc2231Param,
  splitMultipartBody,
} from "./email-mime-decode.js";
import { parseMsgBytes } from "./msg-parser.js";

export { decodeBytesWithCharset, stripHtmlToText };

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
  cc?: string;
  bcc?: string;
  replyTo?: string;
  date: string;
  bodyText: string;
  attachments: ParsedEmailAttachment[];
}

const MAX_MIME_DEPTH = 10;

function trimAsciiWhitespace(raw: string): string {
  // Never use String.trim() on raw latin1-decoded UTF-8 bytes: 0xA0 is the trailing byte of '토' (#526).
  return raw.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");
}

function parseHeaders(headerBlock: string): Map<string, string> {
  const unfolded = headerBlock.replace(/\r?\n[ \t]+/g, " ");
  const rawEntries: Array<[string, string]> = [];
  let ctCharset: string | undefined;
  for (const line of unfolded.split(/\r?\n/)) {
    const sep = line.indexOf(":");
    if (sep <= 0) continue;
    const key = trimAsciiWhitespace(line.slice(0, sep)).toLowerCase();
    const rawVal = trimAsciiWhitespace(line.slice(sep + 1));
    rawEntries.push([key, rawVal]);
    if (key === "content-type") ctCharset = extractCharset(rawVal);
  }
  const map = new Map<string, string>();
  for (const [key, rawVal] of rawEntries) {
    map.set(key, decodeHeaderValueWithCharset(rawVal, ctCharset));
  }
  return map;
}

function splitHeaderAndBody(raw: string): [string, string] {
  if (raw.startsWith("\r\n")) return ["", raw.slice(2)];
  if (raw.startsWith("\n")) return ["", raw.slice(1)];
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
  const ext = extractRfc2231Param(disp, "filename") ?? extractRfc2231Param(ct, "name");
  if (ext) return ext;
  const match =
    /filename="([^"]+)"/i.exec(disp) ??
    /filename=([^;\r\n]+)/i.exec(disp) ??
    /name="([^"]+)"/i.exec(ct) ??
    /name=([^;\r\n]+)/i.exec(ct);
  return match?.[1] ? decodeRfc2047Word(match[1].trim()) : undefined;
}

function detectHtmlMetaCharset(bytes: Uint8Array): string | undefined {
  const head = decodeRawLatin1(bytes.subarray(0, Math.min(bytes.byteLength, 2048)));
  const m =
    /<meta[^>]+charset=["']?\s*([a-zA-Z0-9._-]+)/i.exec(head) ??
    /<meta[^>]+content=["'][^"']*charset=\s*([a-zA-Z0-9._-]+)/i.exec(head);
  return m?.[1]?.trim();
}

function extractNestedSubjectFilename(rawBody: string): string {
  const [nestedHdr] = splitHeaderAndBody(rawBody);
  const subject = parseHeaders(nestedHdr).get("subject")?.trim();
  if (!subject) return "attached-message.eml";
  const safe = subject.replace(/[\\/:*?"<>|]+/g, "_").slice(0, 80);
  return safe.toLowerCase().endsWith(".eml") ? safe : `${safe}.eml`;
}

function collectAlternativeBody(
  chunks: readonly string[],
  attachments: ParsedEmailAttachment[],
  depth: number,
): string | null {
  const altPlain: string[] = [];
  const altHtml: string[] = [];
  for (const chunk of chunks) {
    if (chunk.startsWith("--")) break;
    const trimmed = chunk.replace(/^\r?\n/, "");
    const [subRawHeaders, subRawBody] = splitHeaderAndBody(trimmed);
    const subHeaders = parseHeaders(subRawHeaders);
    const subCt = (subHeaders.get("content-type") ?? "text/plain").toLowerCase();
    const bucket: string[] = [];
    parseMimeNode(subHeaders, subRawBody.replace(/\r?\n$/, ""), attachments, bucket, depth + 1);
    const nonEmpty = bucket.filter((s) => s.trim().length > 0);
    if (nonEmpty.length === 0) continue;
    const isHtmlPart = subCt.startsWith("text/html") || /text\/html/i.test(subRawBody);
    if (isHtmlPart) altHtml.push(...nonEmpty);
    else altPlain.push(...nonEmpty);
  }
  const chosen = altPlain.length > 0 ? altPlain : altHtml;
  return chosen.length > 0 ? chosen.join("\n\n") : null;
}

function handleMultipartNode(
  lowerCt: string,
  boundary: string,
  rawBody: string,
  attachments: ParsedEmailAttachment[],
  bodyParts: string[],
  depth: number,
): void {
  const chunks = splitMultipartBody(rawBody, boundary);
  if (lowerCt.startsWith("multipart/alternative")) {
    const chosen = collectAlternativeBody(chunks, attachments, depth);
    if (chosen) bodyParts.push(chosen);
    return;
  }
  for (const chunk of chunks) {
    const [subRawHeaders, subRawBody] = splitHeaderAndBody(chunk.replace(/^\r?\n/, ""));
    parseMimeNode(
      parseHeaders(subRawHeaders),
      subRawBody.replace(/\r?\n$/, ""),
      attachments,
      bodyParts,
      depth + 1,
    );
  }
}

function pushBodyOrAttachment(
  ct: string,
  lowerCt: string,
  disp: string,
  filename: string | undefined,
  decodedBytes: Uint8Array,
  attachments: ParsedEmailAttachment[],
  bodyParts: string[],
): void {
  if (lowerCt.startsWith("message/rfc822")) {
    attachments.push({
      filename: filename ?? extractNestedSubjectFilename(decodeRawLatin1(decodedBytes)),
      contentType: "message/rfc822",
      size: decodedBytes.byteLength,
    });
    return;
  }
  const isRenderableText = lowerCt.startsWith("text/plain") || lowerCt.startsWith("text/html");
  if (
    filename ||
    disp.includes("attachment") ||
    (!isRenderableText && decodedBytes.byteLength > 0)
  ) {
    attachments.push({
      filename: filename ?? "attachment.bin",
      contentType: ct.split(";")[0]?.trim() || "application/octet-stream",
      size: decodedBytes.byteLength,
    });
    if (!isRenderableText || disp.includes("attachment")) return;
  }
  const charset = extractCharset(ct);
  if (lowerCt.startsWith("text/plain")) {
    bodyParts.push(decodeBytesWithCharset(decodedBytes, charset));
  } else if (lowerCt.startsWith("text/html")) {
    const htmlCharset = charset ?? detectHtmlMetaCharset(decodedBytes);
    bodyParts.push(stripHtmlToText(decodeBytesWithCharset(decodedBytes, htmlCharset)));
  }
}

function parseMimeNode(
  headers: Map<string, string>,
  rawBody: string,
  attachments: ParsedEmailAttachment[],
  bodyParts: string[],
  depth: number,
): void {
  if (depth > MAX_MIME_DEPTH) return;
  const ct = headers.get("content-type") ?? "text/plain";
  const lowerCt = ct.toLowerCase();
  const boundary = extractBoundary(ct);
  if (lowerCt.startsWith("multipart/") && boundary) {
    handleMultipartNode(lowerCt, boundary, rawBody, attachments, bodyParts, depth);
    return;
  }
  const te = headers.get("content-transfer-encoding") ?? "";
  const disp = (headers.get("content-disposition") ?? "").toLowerCase();
  const decodedBytes = decodePartBody(rawBody, te);
  pushBodyOrAttachment(
    ct,
    lowerCt,
    disp,
    extractFilename(headers),
    decodedBytes,
    attachments,
    bodyParts,
  );
}

export function isCfbfMsgMagic(bytes: Uint8Array): boolean {
  return isCfbfMagic(bytes);
}

/** Parses RFC 5322 `.eml` MIME emails or Outlook `.msg` OLE2 CFBF containers (#734). */
export function parseEmailBytes(bytes: Uint8Array, fileName = "message.eml"): ParsedEmail {
  if (isCfbfMsgMagic(bytes) || fileName.toLowerCase().endsWith(".msg")) {
    return parseMsgBytes(bytes, fileName, stripHtmlToText);
  }

  const rawLatin1 = decodeRawLatin1(bytes);
  const [headerBlock, bodyBlock] = splitHeaderAndBody(rawLatin1);
  const headers = parseHeaders(headerBlock);
  const attachments: ParsedEmailAttachment[] = [];
  const bodyParts: string[] = [];
  parseMimeNode(headers, bodyBlock, attachments, bodyParts, 0);
  const bodyText = bodyParts.join("\n\n").trim();

  const cc = headers.get("cc") ?? "";
  const bcc = headers.get("bcc") ?? "";
  const replyTo = headers.get("reply-to") ?? "";
  return {
    format: "eml",
    subject: headers.get("subject") || fileName,
    from: headers.get("from") ?? "",
    to: headers.get("to") ?? "",
    ...(cc ? { cc } : {}),
    ...(bcc ? { bcc } : {}),
    ...(replyTo ? { replyTo } : {}),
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

export interface WrappedEmailLine {
  text: string;
  joinBefore: "\n" | " " | "";
}

function flushWrappedSegment(
  current: string,
  ch: string,
  lastBreakIdx: number,
  out: WrappedEmailLine[],
  nextJoin: "\n" | " " | "",
): { next: string; nextJoin: "\n" | " " | "" } {
  if (lastBreakIdx > Math.floor(current.length * 0.4)) {
    out.push({ text: current.slice(0, lastBreakIdx).trimEnd(), joinBefore: nextJoin });
    return { next: current.slice(lastBreakIdx + 1) + ch, nextJoin: " " };
  }
  const endsSpace = /\s$/.test(current);
  out.push({ text: current.trimEnd(), joinBefore: nextJoin });
  return {
    next: ch === " " ? "" : ch,
    nextJoin: ch === " " || endsSpace ? " " : "",
  };
}

/** Wraps a single line into segments retaining soft-wrap joiners for cross-line search (#1024). */
export function wrapEmailLineDetailed(line: string, maxUnits = 74): WrappedEmailLine[] {
  if (line.length === 0) return [{ text: "", joinBefore: "\n" }];
  const out: WrappedEmailLine[] = [];
  let current = "";
  let joinBefore: "\n" | " " | "" = "\n";
  let width = 0;
  let lastBreakIdx = -1;
  for (const ch of line) {
    const cw = charDisplayWidth(ch);
    if (ch === " " || ch === "\t") lastBreakIdx = current.length;
    if (width + cw > maxUnits && current.length > 0) {
      const res = flushWrappedSegment(current, ch, lastBreakIdx, out, joinBefore);
      current = res.next;
      joinBefore = res.nextJoin;
      width = measureDisplayWidth(current);
      lastBreakIdx = -1;
    } else {
      current += ch;
      width += cw;
    }
  }
  if (current.length > 0 || out.length === 0) out.push({ text: current, joinBefore });
  return out;
}

/** Wraps a single line into multiple lines keeping CJK/ASCII visual width within `maxUnits`. */
export function wrapEmailLine(line: string, maxUnits = 74): string[] {
  return wrapEmailLineDetailed(line, maxUnits).map((seg) => seg.text);
}

function buildEmailHeaderLines(
  email: ParsedEmail,
  options?: { hideAddressHeaders?: boolean },
): string[] {
  const hide = Boolean(options?.hideAddressHeaders);
  return [
    `Subject: ${email.subject}`,
    ...(!hide && email.from ? [`From: ${email.from}`] : []),
    ...(!hide && email.to ? [`To: ${email.to}`] : []),
    ...(!hide && email.cc ? [`Cc: ${email.cc}`] : []),
    ...(!hide && email.bcc ? [`Bcc: ${email.bcc}`] : []),
    ...(!hide && email.replyTo ? [`Reply-To: ${email.replyTo}`] : []),
    ...(email.date ? [`Date: ${email.date}`] : []),
    ...(email.attachments.length > 0
      ? [`Attachments: ${email.attachments.map((a) => `${a.filename} (${a.size} B)`).join(", ")}`]
      : []),
    "---",
  ];
}

export function paginateEmailWrappedLines(
  email: ParsedEmail,
  linesPerPage: number,
  options?: { hideAddressHeaders?: boolean },
): WrappedEmailLine[][] {
  const wrapped: WrappedEmailLine[] = [];
  for (const line of [...buildEmailHeaderLines(email, options), ...email.bodyText.split(/\r?\n/)]) {
    wrapped.push(...wrapEmailLineDetailed(line));
  }
  const pages: WrappedEmailLine[][] = [];
  for (let i = 0; i < wrapped.length; i += linesPerPage) {
    pages.push(wrapped.slice(i, i + linesPerPage));
  }
  return pages.length > 0 ? pages : [[{ text: email.subject, joinBefore: "\n" }]];
}

export function paginateEmailLines(
  email: ParsedEmail,
  linesPerPage: number,
  options?: { hideAddressHeaders?: boolean },
): string[][] {
  return paginateEmailWrappedLines(email, linesPerPage, options).map((p) => p.map((l) => l.text));
}

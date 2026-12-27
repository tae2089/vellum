import { documentWarnings } from "../document-warnings.js";
import { decodeRawLatin1 } from "../pdf-raw-latin1.js";
import { isCfbfMagic } from "./cfbf-reader.js";
import {
  extractBoundary,
  extractCharset,
  extractFilename,
  parseEmailHeaders,
  splitHeaderAndBody,
} from "./email-headers.js";
import { sanitizeEmailHtml, stripHtmlToText } from "./email-html.js";
import { EMAIL_WARNINGS } from "./email-limits.js";
import { decodeBytesWithCharset, decodePartBody, splitMultipartBody } from "./email-mime-decode.js";
import { parseMsgBytes } from "./msg-parser.js";

export {
  type EmailDisplayOptions,
  type PaginatedEmailResult,
  paginateEmailLines,
  paginateEmailWithStats,
  paginateEmailWrappedLines,
  type WrappedEmailLine,
  wrapEmailLine,
  wrapEmailLineDetailed,
} from "./email-pagination.js";
export {
  decodeBytesWithCharset,
  EMAIL_WARNINGS,
  parseEmailHeaders,
  sanitizeEmailHtml,
  stripHtmlToText,
};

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
  warnings?: string[];
}

const MAX_MIME_DEPTH = 10;

interface MimeContext {
  attachments: ParsedEmailAttachment[];
  warnings: Set<string>;
}

function parseHeadersTracked(headerBlock: string, context: MimeContext): Map<string, string> {
  const parsed = parseEmailHeaders(headerBlock);
  if (parsed.truncated) context.warnings.add(EMAIL_WARNINGS.headerTruncated);
  return parsed.headers;
}

function detectHtmlMetaCharset(bytes: Uint8Array): string | undefined {
  const head = decodeRawLatin1(bytes.subarray(0, Math.min(bytes.byteLength, 2048)));
  const m =
    /<meta[^>]+charset=["']?\s*([a-zA-Z0-9._-]+)/i.exec(head) ??
    /<meta[^>]+content=["'][^"']*charset=\s*([a-zA-Z0-9._-]+)/i.exec(head);
  return m?.[1]?.trim();
}

function extractNestedSubjectFilename(rawBody: string, context: MimeContext): string {
  const [nestedHdr] = splitHeaderAndBody(rawBody);
  const subject = parseHeadersTracked(nestedHdr, context).get("subject")?.trim();
  if (!subject) return "attached-message.eml";
  const safe = subject.replace(/[\\/:*?"<>|]+/g, "_").slice(0, 80);
  return safe.toLowerCase().endsWith(".eml") ? safe : `${safe}.eml`;
}

function collectAlternativeBody(
  chunks: readonly string[],
  context: MimeContext,
  depth: number,
): string | null {
  const altPlain: string[] = [];
  const altHtml: string[] = [];
  for (const chunk of chunks) {
    if (chunk.startsWith("--")) break;
    const trimmed = chunk.replace(/^\r?\n/, "");
    const [subRawHeaders, subRawBody] = splitHeaderAndBody(trimmed);
    const subHeaders = parseHeadersTracked(subRawHeaders, context);
    const subCt = (subHeaders.get("content-type") ?? "text/plain").toLowerCase();
    const bucket: string[] = [];
    parseMimeNode(subHeaders, subRawBody.replace(/\r?\n$/, ""), context, bucket, depth + 1);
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
  context: MimeContext,
  bodyParts: string[],
  depth: number,
): void {
  const { chunks, complete } = splitMultipartBody(rawBody, boundary);
  if (!complete) context.warnings.add(documentWarnings.emailIncomplete);
  if (lowerCt.startsWith("multipart/alternative")) {
    const chosen = collectAlternativeBody(chunks, context, depth);
    if (chosen) bodyParts.push(chosen);
    return;
  }
  for (const chunk of chunks) {
    const [subRawHeaders, subRawBody] = splitHeaderAndBody(chunk.replace(/^\r?\n/, ""));
    parseMimeNode(
      parseHeadersTracked(subRawHeaders, context),
      subRawBody.replace(/\r?\n$/, ""),
      context,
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
  context: MimeContext,
  bodyParts: string[],
): void {
  if (lowerCt.startsWith("message/rfc822")) {
    context.attachments.push({
      filename: filename ?? extractNestedSubjectFilename(decodeRawLatin1(decodedBytes), context),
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
    context.attachments.push({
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
    const sanitized = sanitizeEmailHtml(decodeBytesWithCharset(decodedBytes, htmlCharset));
    if (sanitized.truncated) context.warnings.add(EMAIL_WARNINGS.htmlTruncated);
    bodyParts.push(sanitized.text);
  }
}

function parseMimeNode(
  headers: Map<string, string>,
  rawBody: string,
  context: MimeContext,
  bodyParts: string[],
  depth: number,
): void {
  if (depth > MAX_MIME_DEPTH) {
    context.warnings.add(documentWarnings.emailDepth);
    return;
  }
  const ct = headers.get("content-type") ?? "text/plain";
  const lowerCt = ct.toLowerCase();
  if (lowerCt.startsWith("multipart/")) {
    const boundary = extractBoundary(ct);
    if (boundary) {
      handleMultipartNode(lowerCt, boundary, rawBody, context, bodyParts, depth);
      return;
    }
    context.warnings.add(documentWarnings.emailIncomplete);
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
    context,
    bodyParts,
  );
}

export function isCfbfMsgMagic(bytes: Uint8Array): boolean {
  return isCfbfMagic(bytes);
}

/** Parses RFC 5322 `.eml` MIME emails or Outlook `.msg` OLE2 CFBF containers (#734, #1286, #1290, #1626). */
export function parseEmailBytes(bytes: Uint8Array, fileName = "message.eml"): ParsedEmail {
  if (isCfbfMsgMagic(bytes) || fileName.toLowerCase().endsWith(".msg")) {
    return parseMsgBytes(bytes, fileName);
  }

  const rawLatin1 = decodeRawLatin1(bytes);
  const [headerBlock, bodyBlock] = splitHeaderAndBody(rawLatin1);
  const context: MimeContext = { attachments: [], warnings: new Set() };
  const headers = parseHeadersTracked(headerBlock, context);
  const bodyParts: string[] = [];
  parseMimeNode(headers, bodyBlock, context, bodyParts, 0);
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
    attachments: context.attachments,
    ...(context.warnings.size ? { warnings: [...context.warnings] } : {}),
  };
}

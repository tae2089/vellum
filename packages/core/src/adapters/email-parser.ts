import { documentWarnings } from "../document-warnings.js";
import { decodeRawLatin1 } from "../pdf-raw-latin1.js";
import { isCfbfMagic } from "./cfbf-reader.js";
import {
  extractBoundary,
  extractCharset,
  extractFilename,
  extractHeaderParamLinear,
  parseEmailHeaders,
  splitHeaderAndBody,
} from "./email-headers.js";
import { sanitizeEmailHtml, stripHtmlToText } from "./email-html.js";
import { EMAIL_WARNINGS } from "./email-limits.js";
import { decodeBytesWithCharset, decodePartBody, splitMultipartBody } from "./email-mime-decode.js";
import { parseMsgBytes } from "./msg-parser.js";
import { detectMsgHtmlCharset } from "./msg-text.js";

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

function extractNestedSubjectFilename(rawBody: string, context: MimeContext): string {
  const [nestedHdr] = splitHeaderAndBody(rawBody);
  const subject = parseHeadersTracked(nestedHdr, context).get("subject")?.trim();
  if (!subject) return "attached-message.eml";
  const safe = subject.replace(/[\\/:*?"<>|]+/g, "_").slice(0, 80);
  return safe.toLowerCase().endsWith(".eml") ? safe : `${safe}.eml`;
}

interface MimePart {
  headers: Map<string, string>;
  rawBody: string;
}

/** The newline before the boundary is already excluded, so trailing newlines are content (#2563). */
function parseMimePart(chunk: string, context: MimeContext): MimePart {
  const [rawHeaders, rawBody] = splitHeaderAndBody(chunk.replace(/^\r?\n/, ""));
  return { headers: parseHeadersTracked(rawHeaders, context), rawBody };
}

function normalizeContentId(value: string | undefined): string {
  return (value ?? "").trim().replace(/^<|>$/g, "");
}

function findRelatedRoot(ct: string, parts: readonly MimePart[]): MimePart | undefined {
  if (!ct.toLowerCase().startsWith("multipart/related")) return undefined;
  const start = normalizeContentId(extractHeaderParamLinear(ct, "start"));
  if (!start) return undefined;
  return parts.find((part) => normalizeContentId(part.headers.get("content-id")) === start);
}

/** Keeps a non-root related part out of the body but still lists it as an attachment (#2565). */
function collectRelatedResource(part: MimePart, context: MimeContext, depth: number): void {
  const text: string[] = [];
  const before = context.attachments.length;
  parseMimeNode(part.headers, part.rawBody, context, text, depth);
  if (text.length === 0 || context.attachments.length > before) return;
  const te = part.headers.get("content-transfer-encoding") ?? "";
  context.attachments.push({
    filename: "attachment.bin",
    contentType: mediaType(part.headers.get("content-type") ?? "text/plain"),
    size: decodePartBody(part.rawBody, te).byteLength,
  });
}

function mediaType(ct: string): string {
  return ct.split(";")[0]?.trim() || "application/octet-stream";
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
    const part = parseMimePart(chunk, context);
    const subCt = (part.headers.get("content-type") ?? "text/plain").toLowerCase();
    const bucket: string[] = [];
    parseMimeNode(part.headers, part.rawBody, context, bucket, depth + 1);
    const nonEmpty = bucket.filter((s) => s.trim().length > 0);
    if (nonEmpty.length === 0) continue;
    const isHtmlPart = subCt.startsWith("text/html") || /text\/html/i.test(part.rawBody);
    if (isHtmlPart) altHtml.push(...nonEmpty);
    else altPlain.push(...nonEmpty);
  }
  const chosen = altPlain.length > 0 ? altPlain : altHtml;
  return chosen.length > 0 ? chosen.join("\n\n") : null;
}

function handleMultipartNode(
  ct: string,
  boundary: string,
  rawBody: string,
  context: MimeContext,
  bodyParts: string[],
  depth: number,
): void {
  const { chunks, complete } = splitMultipartBody(rawBody, boundary);
  if (!complete) context.warnings.add(documentWarnings.emailIncomplete);
  if (ct.toLowerCase().startsWith("multipart/alternative")) {
    const chosen = collectAlternativeBody(chunks, context, depth);
    if (chosen) bodyParts.push(chosen);
    return;
  }
  const parts = chunks.map((chunk) => parseMimePart(chunk, context));
  const root = findRelatedRoot(ct, parts);
  for (const part of parts) {
    if (root && part !== root) collectRelatedResource(part, context, depth + 1);
    else parseMimeNode(part.headers, part.rawBody, context, bodyParts, depth + 1);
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
      contentType: mediaType(ct),
      size: decodedBytes.byteLength,
    });
    if (!isRenderableText || disp.includes("attachment")) return;
  }
  const charset = extractCharset(ct);
  if (lowerCt.startsWith("text/plain")) {
    bodyParts.push(decodeBytesWithCharset(decodedBytes, charset).replace(/\r?\n$/, ""));
  } else if (lowerCt.startsWith("text/html")) {
    const htmlCharset = charset ?? detectMsgHtmlCharset(decodedBytes, "utf-8");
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
  const disp = (headers.get("content-disposition") ?? "").toLowerCase();
  if (lowerCt.startsWith("multipart/")) {
    if (depth > 0 && /^\s*attachment\s*(?:;|$)/.test(disp)) {
      context.attachments.push({
        filename: extractFilename(headers) ?? "attachment.bin",
        contentType: mediaType(ct),
        size: rawBody.length,
      });
      return;
    }
    const boundary = extractBoundary(ct);
    if (boundary) {
      handleMultipartNode(ct, boundary, rawBody, context, bodyParts, depth);
      return;
    }
    context.warnings.add(documentWarnings.emailIncomplete);
  }
  const te = headers.get("content-transfer-encoding") ?? "";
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

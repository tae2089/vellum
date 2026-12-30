import { VellumError } from "../errors.js";
import { decodeRawLatin1 } from "../pdf-raw-latin1.js";
import type { RandomAccessSource } from "../random-access-source.js";
import { withLazyReader } from "./email-body-parts.js";
import {
  extractBoundary,
  extractCharset,
  extractFilename,
  parseEmailHeaders,
} from "./email-headers.js";
import { sanitizeEmailHtml } from "./email-html.js";
import { MAX_EMAIL_BODY_CHARS } from "./email-limits.js";
import { decodeBytesWithCharset, decodePartBody } from "./email-mime-decode.js";
import type { ParsedEmail, ParsedEmailAttachment } from "./email-parser.js";

const CHUNK_SIZE = 1024 * 1024;
const HEADER_SCAN_LIMIT = 256 * 1024;
const DEFAULT_MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;
const MAX_MULTIPART_DEPTH = 16;
const textEncoder = new TextEncoder();

function matchesAt(haystack: Uint8Array, needle: Uint8Array, pos: number): boolean {
  for (let j = 1; j < needle.byteLength; j++) {
    if (haystack[pos + j] !== needle[j]) return false;
  }
  return true;
}

function findBytes(haystack: Uint8Array, needle: Uint8Array, from = 0): number {
  const limit = haystack.byteLength - needle.byteLength;
  const first = needle[0];
  if (first === undefined) return -1;
  for (let i = from; i <= limit; i++) {
    if (haystack[i] === first && matchesAt(haystack, needle, i)) return i;
  }
  return -1;
}

function findHeaderEnd(buf: Uint8Array): { headerEnd: number; bodyStart: number } | null {
  const crlf = findBytes(buf, textEncoder.encode("\r\n\r\n"));
  const lf = findBytes(buf, textEncoder.encode("\n\n"));
  if (crlf >= 0 && (lf < 0 || crlf <= lf)) return { headerEnd: crlf, bodyStart: crlf + 4 };
  if (lf >= 0) return { headerEnd: lf, bodyStart: lf + 2 };
  return null;
}

function isBoundaryAtLineStart(
  chunk: Uint8Array,
  hit: number,
  cursor: number,
  startOffset: number,
  prevByte: number,
  needleLen: number,
): boolean {
  const abs = cursor + hit;
  const before = hit > 0 ? (chunk[hit - 1] ?? 0) : prevByte;
  const lineStartOk = abs === startOffset || before === 0x0a || before === 0x0d;
  if (!lineStartOk) return false;
  const afterPos = hit + needleLen;
  if (afterPos >= chunk.byteLength) return true;
  const b0 = chunk[afterPos];
  return (
    b0 === 0x0d ||
    b0 === 0x0a ||
    b0 === 0x20 ||
    b0 === 0x09 ||
    (b0 === 0x2d && chunk[afterPos + 1] === 0x2d)
  );
}

async function scanBoundaryOffsets(
  source: RandomAccessSource,
  boundary: string,
  startOffset: number,
  endOffset = source.size,
): Promise<number[]> {
  const needle = textEncoder.encode(`--${boundary}`);
  const overlap = needle.byteLength + 4;
  const positions: number[] = [];
  let cursor = startOffset;
  let prevByte = 0x0a;
  while (cursor < endOffset) {
    const readLen = Math.min(CHUNK_SIZE, endOffset - cursor);
    const chunk = await source.readSlice(cursor, readLen);
    let idx = 0;
    while (idx < chunk.byteLength) {
      const hit = findBytes(chunk, needle, idx);
      if (hit < 0) break;
      const abs = cursor + hit;
      if (
        isBoundaryAtLineStart(chunk, hit, cursor, startOffset, prevByte, needle.byteLength) &&
        (positions.length === 0 || abs > (positions.at(-1) ?? -1))
      ) {
        positions.push(abs);
      }
      idx = hit + needle.byteLength;
    }
    if (cursor + readLen >= endOffset) break;
    const step = Math.max(1, readLen - overlap);
    prevByte = chunk[step - 1] ?? 0x0a;
    cursor += step;
  }
  return positions;
}

function estimateDecodedSize(rawLen: number, encoding: string): number {
  return encoding.toLowerCase() === "base64" ? Math.floor((rawLen * 3) / 4) : rawLen;
}

function makeLazyRangeReader(
  source: RandomAccessSource,
  start: number,
  end: number,
  encoding: string,
  maxBytes: number,
): () => Promise<Uint8Array | undefined> {
  return async () => {
    const rawLen = Math.max(0, end - start);
    const est = estimateDecodedSize(rawLen, encoding);
    if (est > maxBytes) {
      throw new VellumError(
        "STREAMING_MEMORY_LIMIT_EXCEEDED",
        `Email attachment (${est} bytes) exceeds download memory limit (${maxBytes} bytes).`,
        { details: { sizeBytes: est, maxDocumentBytes: maxBytes } },
      );
    }
    const raw = await source.readSlice(start, rawLen);
    return decodePartBody(decodeRawLatin1(raw), encoding);
  };
}

interface MultipartState {
  bodyText: string;
  monospaceLines?: number[];
  attachments: ParsedEmailAttachment[];
  warnings: string[];
}

async function readTextPart(
  source: RandomAccessSource,
  partBodyStart: number,
  partEnd: number,
  enc: string,
  charset: string | undefined,
  isHtml: boolean,
  state: MultipartState,
): Promise<void> {
  const rawLen = Math.min(partEnd - partBodyStart, MAX_EMAIL_BODY_CHARS * 2);
  const bytes = decodePartBody(
    decodeRawLatin1(await source.readSlice(partBodyStart, Math.max(0, rawLen))),
    enc,
  );
  const text = decodeBytesWithCharset(bytes, charset ?? "utf-8");
  if (!isHtml) {
    state.bodyText = text.slice(0, MAX_EMAIL_BODY_CHARS);
    return;
  }
  const sanitized = sanitizeEmailHtml(text);
  if (sanitized.truncated) state.warnings.push("Email HTML body was truncated.");
  state.bodyText = sanitized.text;
  if (sanitized.monospaceLines.length > 0) state.monospaceLines = sanitized.monospaceLines;
}

async function handleMultipartSegment(
  source: RandomAccessSource,
  partStart: number,
  partEnd: number,
  maxAttachmentBytes: number,
  depth: number,
  state: MultipartState,
): Promise<boolean> {
  const headProbe = await source.readSlice(partStart, Math.min(16_384, partEnd - partStart));
  if (headProbe[0] === 0x2d && headProbe[1] === 0x2d) return false;
  const split = findHeaderEnd(headProbe);
  if (!split) return true;
  const rawHdr = decodeRawLatin1(headProbe.subarray(0, split.headerEnd)).replace(/^\r?\n/, "");
  const partHeaders = parseEmailHeaders(rawHdr).headers;
  const rawContentType = partHeaders.get("content-type") ?? "text/plain";
  const pType = rawContentType.toLowerCase();
  const disp = (partHeaders.get("content-disposition") ?? "").toLowerCase();
  const enc = partHeaders.get("content-transfer-encoding") ?? "8bit";
  const partBodyStart = partStart + split.bodyStart;
  if (pType.startsWith("multipart/") && depth < MAX_MULTIPART_DEPTH) {
    const nestedBoundary = extractBoundary(rawContentType);
    if (nestedBoundary) {
      await processMultipartBody(
        source,
        nestedBoundary,
        partBodyStart,
        partEnd,
        maxAttachmentBytes,
        depth + 1,
        state,
      );
      return true;
    }
  }
  const filename = extractFilename(partHeaders);
  if (disp.startsWith("attachment") || filename) {
    const att: ParsedEmailAttachment = {
      filename: filename || `attachment-${state.attachments.length + 1}.bin`,
      contentType: pType.split(";")[0]?.trim() || "application/octet-stream",
      size: estimateDecodedSize(Math.max(0, partEnd - partBodyStart), enc),
    };
    const reader = makeLazyRangeReader(source, partBodyStart, partEnd, enc, maxAttachmentBytes);
    state.attachments.push(withLazyReader(att, reader));
    return true;
  }
  if (!state.bodyText && (pType.startsWith("text/plain") || pType.startsWith("text/html"))) {
    const charset = extractCharset(rawContentType);
    await readTextPart(
      source,
      partBodyStart,
      partEnd,
      enc,
      charset,
      pType.startsWith("text/html"),
      state,
    );
  }
  return true;
}

async function processMultipartBody(
  source: RandomAccessSource,
  boundary: string,
  topBodyStart: number,
  topBodyEnd: number,
  maxAttachmentBytes: number,
  depth: number,
  state: MultipartState,
): Promise<void> {
  const markerBytes = textEncoder.encode(`--${boundary}`);
  const offsets = await scanBoundaryOffsets(source, boundary, topBodyStart, topBodyEnd);
  for (let i = 0; i + 1 < offsets.length; i++) {
    const partStart = (offsets[i] ?? 0) + markerBytes.byteLength;
    const partEnd = offsets[i + 1] ?? partStart;
    if (partStart >= partEnd) continue;
    if (
      !(await handleMultipartSegment(source, partStart, partEnd, maxAttachmentBytes, depth, state))
    ) {
      break;
    }
  }
}

/**
 * Streams an RFC 822 `.eml` message from a `RandomAccessSource`, scanning MIME boundaries in
 * `1 MiB` chunks so 500 MB+ base64 attachments are indexed as lazy byte-range readers (#3989).
 */
export async function parseEmlStream(
  source: RandomAccessSource,
  fileName: string,
  options?: { maxAttachmentBytes?: number },
): Promise<ParsedEmail> {
  const maxAttachmentBytes = options?.maxAttachmentBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES;
  const topSlice = await source.readSlice(0, Math.min(HEADER_SCAN_LIMIT, source.size));
  const topSplit = findHeaderEnd(topSlice);
  const topHeaderRaw = decodeRawLatin1(
    topSplit ? topSlice.subarray(0, topSplit.headerEnd) : topSlice,
  );
  const { headers } = parseEmailHeaders(topHeaderRaw);
  const topBodyStart = topSplit ? topSplit.bodyStart : topSlice.byteLength;
  const topContentType = headers.get("content-type") ?? "text/plain";
  const boundary = extractBoundary(topContentType);
  const state: MultipartState = { bodyText: "", attachments: [], warnings: [] };

  if (!boundary) {
    const enc = headers.get("content-transfer-encoding") ?? "8bit";
    const charset = extractCharset(topContentType);
    await readTextPart(
      source,
      topBodyStart,
      source.size,
      enc,
      charset,
      topContentType.toLowerCase().startsWith("text/html"),
      state,
    );
  } else {
    await processMultipartBody(
      source,
      boundary,
      topBodyStart,
      source.size,
      maxAttachmentBytes,
      0,
      state,
    );
  }
  const cc = headers.get("cc");
  const bcc = headers.get("bcc");
  return {
    format: "eml",
    subject: headers.get("subject") || fileName,
    from: headers.get("from") ?? "",
    to: headers.get("to") ?? "",
    ...(cc ? { cc } : {}),
    ...(bcc ? { bcc } : {}),
    date: headers.get("date") ?? "",
    bodyText: state.bodyText,
    ...(state.monospaceLines ? { monospaceLines: state.monospaceLines } : {}),
    attachments: state.attachments,
    ...(state.warnings.length > 0 ? { warnings: state.warnings } : {}),
  };
}

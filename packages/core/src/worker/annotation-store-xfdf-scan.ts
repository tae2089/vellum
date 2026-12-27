import { VellumError } from "../errors.js";

/** Maximum XFDF input size (UTF-8 bytes) accepted before coordinate normalization (#1382). */
export const MAX_XFDF_INPUT_BYTES = 32 * 1024 * 1024;
/** Maximum annotation element count accepted before coordinate normalization (#951, #1382). */
export const MAX_XFDF_ANNOTATION_COUNT = 5_000;

const SUPPORTED_TAGS = new Set([
  "highlight",
  "underline",
  "strikeout",
  "square",
  "line",
  "polyline",
  "polygon",
  "ink",
  "freetext",
  "text",
  "redact",
  "watermark",
  "stamp",
]);
const BODY_NORM_TAGS = new Set(["polyline", "polygon", "line", "ink"]);

export interface AnnotSpan {
  tag: string;
  tagStart: number;
  attrStart: number;
  attrEnd: number;
  selfClose: boolean;
  bodyStart: number;
  bodyEnd: number;
  endPos: number;
}

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function assertXfdfInputSize(xfdf: string): void {
  if (xfdf.length > MAX_XFDF_INPUT_BYTES) {
    throw new VellumError(
      "XFDF_IMPORT_FAILED",
      `XFDF input exceeds size limit (${MAX_XFDF_INPUT_BYTES} bytes).`,
    );
  }
  if (
    xfdf.length > Math.floor(MAX_XFDF_INPUT_BYTES / 3) &&
    utf8ByteLength(xfdf) > MAX_XFDF_INPUT_BYTES
  ) {
    throw new VellumError(
      "XFDF_IMPORT_FAILED",
      `XFDF input exceeds size limit (${MAX_XFDF_INPUT_BYTES} bytes).`,
    );
  }
}

function isTagNameChar(code: number): boolean {
  return (
    (code >= 97 && code <= 122) ||
    (code >= 65 && code <= 90) ||
    (code >= 48 && code <= 57) ||
    code === 45 ||
    code === 58 ||
    code === 95
  );
}

function findTagEnd(xml: string, start: number): number {
  let quote = 0;
  for (let i = start; i < xml.length; i += 1) {
    const c = xml.charCodeAt(i);
    if (quote !== 0) {
      if (c === quote) quote = 0;
    } else if (c === 34 || c === 39) {
      quote = c;
    } else if (c === 62) {
      return i;
    }
  }
  return -1;
}

function scanSpecialStart(xml: string, lt: number): number {
  if (xml.startsWith("<!--", lt)) {
    const end = xml.indexOf("-->", lt + 4);
    return end === -1 ? xml.length : end + 3;
  }
  const gt = xml.indexOf(">", lt + 1);
  return gt === -1 ? xml.length : gt + 1;
}

function buildAnnotSpan(
  xfdf: string,
  tag: string,
  lt: number,
  nameEnd: number,
  gt: number,
): AnnotSpan {
  let attrEnd = gt;
  while (attrEnd > nameEnd && xfdf.charCodeAt(attrEnd - 1) <= 32) attrEnd -= 1;
  const selfClose = attrEnd > nameEnd && xfdf.charCodeAt(attrEnd - 1) === 47;
  if (selfClose) attrEnd -= 1;
  return {
    tag,
    tagStart: lt,
    attrStart: nameEnd,
    attrEnd: selfClose ? attrEnd : gt,
    selfClose,
    bodyStart: -1,
    bodyEnd: -1,
    endPos: gt + 1,
  };
}

function attachBodySpan(
  xfdf: string,
  span: AnnotSpan,
  gt: number,
  missingCloseTags: Set<string>,
): void {
  if (span.selfClose || !BODY_NORM_TAGS.has(span.tag) || missingCloseTags.has(span.tag)) return;
  const closeTag = `</${span.tag}>`;
  const closeIdx = xfdf.indexOf(closeTag, gt + 1);
  if (closeIdx === -1) {
    missingCloseTags.add(span.tag);
    return;
  }
  span.bodyStart = gt + 1;
  span.bodyEnd = closeIdx;
  span.endPos = closeIdx + closeTag.length;
}

/**
 * Scans supported XFDF annotation elements in a single linear pass and enforces
 * `MAX_XFDF_ANNOTATION_COUNT` before any coordinate normalization runs (#1382).
 */
export function scanAnnotationSpans(xfdf: string, includeBody: boolean): AnnotSpan[] {
  const spans: AnnotSpan[] = [];
  const missingCloseTags = new Set<string>();
  let pos = 0;
  while (pos < xfdf.length) {
    const lt = xfdf.indexOf("<", pos);
    if (lt === -1) break;
    const nextCode = xfdf.charCodeAt(lt + 1);
    if (nextCode === 47 || nextCode === 33 || nextCode === 63) {
      pos = scanSpecialStart(xfdf, lt);
      continue;
    }
    let nameEnd = lt + 1;
    while (nameEnd < xfdf.length && isTagNameChar(xfdf.charCodeAt(nameEnd))) nameEnd += 1;
    const tag = xfdf.slice(lt + 1, nameEnd);
    const gt = findTagEnd(xfdf, nameEnd);
    if (gt === -1) break;
    if (!SUPPORTED_TAGS.has(tag)) {
      pos = gt + 1;
      continue;
    }
    if (spans.length >= MAX_XFDF_ANNOTATION_COUNT) {
      throw new VellumError(
        "XFDF_IMPORT_FAILED",
        `XFDF annotation count exceeds limit (${MAX_XFDF_ANNOTATION_COUNT}).`,
      );
    }
    const span = buildAnnotSpan(xfdf, tag, lt, nameEnd, gt);
    if (includeBody) attachBodySpan(xfdf, span, gt, missingCloseTags);
    spans.push(span);
    pos = span.endPos;
  }
  return spans;
}

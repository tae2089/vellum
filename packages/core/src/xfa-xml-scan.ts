import { VellumError } from "./errors.js";
import type { XfaDataElementSpan } from "./xfa-data-span.js";
import { decodeXmlEntities } from "./xml-entities.js";

const XML_NAME_RE = /^[\p{L}_:][\p{L}\p{N}_.:-]*$/u;
const XML_NAME_CHAR_RE = /[\p{L}\p{N}_.:-]/u;
const XML_WHITESPACE_RE = /^[ \t\n\r]*$/;
// XML 1.0 forbids C0 controls except HT (0x09), LF (0x0A), CR (0x0D), plus U+FFFE/U+FFFF (#1010, #1016).
// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional XML 1.0 control-char validation
const INVALID_XML_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/;

export interface TagSpan {
  start: number;
  end: number;
  openTagEnd: number;
  closeTagStart: number;
  selfClosing: boolean;
}

/** XML 1.0 whitespace characters, including an empty text run. */
export function isXmlWhitespace(value: string): boolean {
  return XML_WHITESPACE_RE.test(value);
}

export function assertValidXmlText(value: string, label: string): void {
  if (INVALID_XML_CHAR_RE.test(value)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Invalid XML 1.0 control character in XFA ${label}.`,
    );
  }
}

export function validateTagName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || !XML_NAME_RE.test(trimmed)) {
    throw new VellumError("PAGE_OPERATION_FAILED", `Invalid XFA XML field name: "${raw}".`);
  }
  return trimmed;
}

function isNameChar(ch: string | undefined): boolean {
  return ch !== undefined && ch.length > 0 && XML_NAME_CHAR_RE.test(ch);
}

export function findTagOpenEnd(xml: string, start: number): number {
  let quote = "";
  for (let i = start + 1; i < xml.length; i++) {
    const ch = xml[i] ?? "";
    if (quote) {
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === ">") return i;
  }
  return -1;
}

function matchesTagAt(xml: string, pos: number, tag: string, isClose: boolean): boolean {
  const prefix = isClose ? `</${tag}` : `<${tag}`;
  if (!xml.startsWith(prefix, pos)) return false;
  const after = xml[pos + prefix.length];
  if (after === undefined || isNameChar(after)) return false;
  return after === ">" || after === "/" || /\s/.test(after);
}

export function readXfaCdata(
  xml: string,
  lt: number,
): { start: number; end: number; next: number; closed: boolean } | null {
  if (!xml.startsWith("<![CDATA[", lt)) return null;
  const start = lt + "<![CDATA[".length;
  const close = xml.indexOf("]]>", start);
  if (close < 0) return { start, end: xml.length, next: xml.length, closed: false };
  return { start, end: close, next: close + "]]>".length, closed: true };
}

export function skipSpecialXmlNode(xml: string, lt: number): number | null {
  if (xml.startsWith("<!--", lt)) {
    const endC = xml.indexOf("-->", lt + 4);
    if (endC < 0) throw new VellumError("PAGE_OPERATION_FAILED", "Unclosed XML comment.");
    return endC + 3;
  }
  const cdata = readXfaCdata(xml, lt);
  if (cdata) {
    if (!cdata.closed)
      throw new VellumError("PAGE_OPERATION_FAILED", "Unclosed XML CDATA section.");
    return cdata.next;
  }
  return null;
}

function findMatchingCloseTag(
  xml: string,
  tag: string,
  searchFrom: number,
): { start: number; end: number } | null {
  let depth = 1;
  let i = searchFrom;
  while (i < xml.length) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) return null;
    const skipped = skipSpecialXmlNode(xml, lt);
    if (skipped !== null) {
      i = skipped;
      continue;
    }
    const gt = findTagOpenEnd(xml, lt);
    if (gt < 0) return null;
    if (matchesTagAt(xml, lt, tag, true)) {
      depth -= 1;
      if (depth === 0) return { start: lt, end: gt + 1 };
    } else if (matchesTagAt(xml, lt, tag, false) && !xml.slice(lt, gt).trimEnd().endsWith("/")) {
      depth += 1;
    }
    i = gt + 1;
  }
  return null;
}

function readTagSpanAt(xml: string, tag: string, lt: number): TagSpan | null {
  if (!matchesTagAt(xml, lt, tag, false)) return null;
  const gt = findTagOpenEnd(xml, lt);
  if (gt < 0) return null;
  const openTagEnd = gt + 1;
  if (xml.slice(lt, gt).trimEnd().endsWith("/")) {
    return { start: lt, end: openTagEnd, openTagEnd, closeTagStart: openTagEnd, selfClosing: true };
  }
  const close = findMatchingCloseTag(xml, tag, openTagEnd);
  if (!close) {
    throw new VellumError("PAGE_OPERATION_FAILED", `Unclosed XFA XML element <${tag}>.`);
  }
  return { start: lt, end: close.end, openTagEnd, closeTagStart: close.start, selfClosing: false };
}

/** Finds all exact-name XML element spans (distinguishing self-closing from paired tags). */
export function findExactTagSpans(xml: string, tag: string): TagSpan[] {
  const spans: TagSpan[] = [];
  let i = 0;
  while (i < xml.length) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) break;
    const skipped = skipSpecialXmlNode(xml, lt);
    if (skipped !== null) {
      i = skipped;
      continue;
    }
    const span = readTagSpanAt(xml, tag, lt);
    if (span) {
      spans.push(span);
      i = span.end;
    } else {
      i = lt + 1;
    }
  }
  return spans;
}

function applyXmlTagToken(
  rawTag: string,
  stack: string[],
  state: { rootClosed: boolean; sawRoot: boolean },
): void {
  if (rawTag.startsWith("/")) {
    const closeName = rawTag.slice(1).trim().split(/\s/)[0] ?? "";
    const top = stack.pop();
    if (!top || top !== closeName) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Mismatched XML closing tag </${closeName}> (expected </${top ?? "none"}>).`,
      );
    }
    if (stack.length === 0) state.rootClosed = true;
    return;
  }
  const isSelf = rawTag.endsWith("/");
  const nameToken = (isSelf ? rawTag.slice(0, -1) : rawTag).trim().split(/\s/)[0] ?? "";
  if (!nameToken || !XML_NAME_RE.test(nameToken)) {
    throw new VellumError("PAGE_OPERATION_FAILED", `Invalid XML tag name <${nameToken}>.`);
  }
  if (state.rootClosed) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Multiple root elements in XFA XML.");
  }
  state.sawRoot = true;
  if (!isSelf) stack.push(nameToken);
}

function consumeXmlMarkup(
  xml: string,
  lt: number,
  stack: string[],
  state: { rootClosed: boolean; sawRoot: boolean },
): number {
  if (xml.startsWith("<?", lt)) {
    const endPi = xml.indexOf("?>", lt + 2);
    if (endPi < 0) throw new VellumError("PAGE_OPERATION_FAILED", "Unclosed XML declaration.");
    return endPi + 2;
  }
  const skipped = skipSpecialXmlNode(xml, lt);
  if (skipped !== null) return skipped;
  const gt = findTagOpenEnd(xml, lt);
  if (gt < 0) throw new VellumError("PAGE_OPERATION_FAILED", "Malformed XML tag.");
  applyXmlTagToken(xml.slice(lt + 1, gt).trim(), stack, state);
  return gt + 1;
}

/** Returns true if `innerXml` contains any non-comment, non-CDATA child element (#1008). */
export function hasChildXmlElement(innerXml: string): boolean {
  let i = 0;
  while (i < innerXml.length) {
    const lt = innerXml.indexOf("<", i);
    if (lt < 0) return false;
    const skipped = skipSpecialXmlNode(innerXml, lt);
    if (skipped !== null) {
      i = skipped;
      continue;
    }
    if (innerXml.startsWith("<?", lt)) {
      const endPi = innerXml.indexOf("?>", lt + 2);
      i = endPi >= 0 ? endPi + 2 : innerXml.length;
      continue;
    }
    return true;
  }
  return false;
}

export type XfaDataToken =
  | { kind: "text"; value: string; explicit: boolean }
  | { kind: "open"; tag: string; attrs: string }
  | { kind: "close"; tag: string };

function readTagTokenAt(
  dataBlock: string,
  lt: number,
): { token: XfaDataToken | null; next: number } {
  const cdata = readXfaCdata(dataBlock, lt);
  if (cdata) {
    return {
      token: {
        kind: "text",
        value: dataBlock.slice(cdata.start, cdata.end),
        explicit: cdata.end > cdata.start,
      },
      next: cdata.next,
    };
  }
  const skipped = skipSpecialXmlNode(dataBlock, lt);
  if (skipped !== null) return { token: null, next: skipped };
  const gt = findTagOpenEnd(dataBlock, lt);
  if (gt < 0) return { token: null, next: dataBlock.length };
  const raw = dataBlock.slice(lt + 1, gt);
  const isClose = raw.startsWith("/");
  const body = isClose ? raw.slice(1) : raw;
  const tag = /^([\p{L}_:][\p{L}\p{N}_.:-]*)/u.exec(body)?.[1];
  const token: XfaDataToken | null = tag
    ? isClose
      ? { kind: "close", tag }
      : { kind: "open", tag, attrs: body.slice(tag.length) }
    : null;
  return { token, next: gt + 1 };
}

function readDataText(raw: string): XfaDataToken {
  const value = decodeXmlEntities(raw);
  return { kind: "text", value, explicit: value !== raw };
}

/** Tokenizes dataset XML and decodes text references only outside CDATA (#4203). */
export function tokenizeXfaDataBlock(
  xml: string,
  dataSpan: XfaDataElementSpan | null,
): XfaDataToken[] {
  if (!dataSpan || dataSpan.selfClosing) return [];
  const dataBlock = xml.slice(dataSpan.openTagEnd, dataSpan.closeTagStart);
  const tokens: XfaDataToken[] = [];
  let i = 0;
  while (i < dataBlock.length) {
    const lt = dataBlock.indexOf("<", i);
    if (lt < 0) {
      tokens.push(readDataText(dataBlock.slice(i)));
      break;
    }
    if (lt > i) tokens.push(readDataText(dataBlock.slice(i, lt)));
    const step = readTagTokenAt(dataBlock, lt);
    if (step.token) tokens.push(step.token);
    i = step.next;
  }
  return tokens;
}

/** Verifies XML 1.0 well-formedness (valid chars, balanced tags, single root) before writing XFA bytes (#800, #1010). */
export function assertWellFormedXml(xml: string): void {
  assertValidXmlText(xml, "document");
  const stack: string[] = [];
  const state = { rootClosed: false, sawRoot: false };
  let i = 0;
  while (i < xml.length) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) {
      if (state.rootClosed && xml.slice(i).trim().length > 0) {
        throw new VellumError("PAGE_OPERATION_FAILED", "Unexpected trailing content in XFA XML.");
      }
      break;
    }
    if (state.rootClosed && xml.slice(i, lt).trim().length > 0) {
      throw new VellumError("PAGE_OPERATION_FAILED", "Unexpected content after XFA XML root.");
    }
    i = consumeXmlMarkup(xml, lt, stack, state);
  }
  if (!state.sawRoot || stack.length > 0) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      stack.length > 0 ? `Unclosed XFA XML tag <${stack.at(-1)}>.` : "Empty XFA XML document.",
    );
  }
}

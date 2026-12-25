import { VellumError } from "./errors.js";

const XML_NAME_RE = /^[\p{L}_:][\p{L}\p{N}_.:-]*$/u;
const XML_NAME_CHAR_RE = /[\p{L}\p{N}_.:-]/u;

export interface TagSpan {
  start: number;
  end: number;
  openTagEnd: number;
  selfClosing: boolean;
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

function findTagOpenEnd(xml: string, start: number): number {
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

function skipSpecialXmlNode(xml: string, lt: number): number | null {
  if (xml.startsWith("<!--", lt)) {
    const endC = xml.indexOf("-->", lt + 4);
    if (endC < 0) throw new VellumError("PAGE_OPERATION_FAILED", "Unclosed XML comment.");
    return endC + 3;
  }
  if (xml.startsWith("<![CDATA[", lt)) {
    const endD = xml.indexOf("]]>", lt + 9);
    if (endD < 0) throw new VellumError("PAGE_OPERATION_FAILED", "Unclosed XML CDATA section.");
    return endD + 3;
  }
  return null;
}

function findMatchingCloseEnd(xml: string, tag: string, searchFrom: number): number {
  let depth = 1;
  let i = searchFrom;
  while (i < xml.length) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) return -1;
    const skipped = skipSpecialXmlNode(xml, lt);
    if (skipped !== null) {
      i = skipped;
      continue;
    }
    const gt = findTagOpenEnd(xml, lt);
    if (gt < 0) return -1;
    if (matchesTagAt(xml, lt, tag, true)) {
      depth -= 1;
      if (depth === 0) return gt + 1;
    } else if (matchesTagAt(xml, lt, tag, false) && !xml.slice(lt, gt).trimEnd().endsWith("/")) {
      depth += 1;
    }
    i = gt + 1;
  }
  return -1;
}

function readTagSpanAt(xml: string, tag: string, lt: number): TagSpan | null {
  if (!matchesTagAt(xml, lt, tag, false)) return null;
  const gt = findTagOpenEnd(xml, lt);
  if (gt < 0) return null;
  if (xml.slice(lt, gt).trimEnd().endsWith("/")) {
    return { start: lt, end: gt + 1, openTagEnd: gt + 1, selfClosing: true };
  }
  const closeEnd = findMatchingCloseEnd(xml, tag, gt + 1);
  if (closeEnd < 0) {
    throw new VellumError("PAGE_OPERATION_FAILED", `Unclosed XFA XML element <${tag}>.`);
  }
  return { start: lt, end: closeEnd, openTagEnd: gt + 1, selfClosing: false };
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

/** Verifies basic XML well-formedness (balanced tags, single root) before writing XFA bytes (#800). */
export function assertWellFormedXml(xml: string): void {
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

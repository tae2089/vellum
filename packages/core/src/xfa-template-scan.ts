import { SaxesParser } from "saxes";
import { findTagOpenEnd } from "./xfa-xml-scan.js";
import { decodeXmlEntities } from "./xml-entities.js";

export type XfaScannedFieldType = "text" | "checkbox" | "choice" | "date" | "numeric" | "signature";

export type XfaAttributes = Readonly<Record<string, string | undefined>>;
export type XfaAttributeReader = (attrs: string) => XfaAttributes;

const EMPTY_ATTRIBUTES: XfaAttributes = Object.freeze(Object.create(null));

/** Parses one attribute span from the template scanner without resolving qualified keys. */
export function createXfaAttributeReader(): XfaAttributeReader {
  const parser = new SaxesParser({ xmlns: false });
  let attributes = EMPTY_ATTRIBUTES;
  parser.on("error", () => {
    // Recoverable errors in old XFA fragments should not abort template extraction.
  });
  parser.on("opentag", (tag) => {
    if (tag.name === "attributes") attributes = tag.attributes;
  });
  return (attrs) => {
    attributes = EMPTY_ATTRIBUTES;
    if (attrs) parser.write(`<attributes${attrs}/>`).close();
    return attributes;
  };
}

export interface XmlTagHeader {
  name: string;
  lowerName: string;
  attrs: string;
  isClose: boolean;
  selfClosing: boolean;
  next: number;
}

const VALUE_TAGS = new Set(["value", "text", "date", "integer", "decimal"]);
const VALUE_PRIORITY = ["value", "text", "date", "integer", "decimal"] as const;
const TAG_NAME_RE = /^([\p{L}_:][\p{L}\p{N}_.:-]*)/u;

/**
 * Skips XML comments, CDATA sections, and processing instructions without throwing
 * on unclosed delimiters so malformed XFA templates scan in strictly linear O(N) time (#1408, #1489).
 */
export function skipSpecialNodeNonThrowing(xml: string, lt: number): number | null {
  if (xml.startsWith("<!--", lt)) {
    const end = xml.indexOf("-->", lt + 4);
    return end >= 0 ? end + 3 : xml.length;
  }
  if (xml.startsWith("<![CDATA[", lt)) {
    const end = xml.indexOf("]]>", lt + 9);
    return end >= 0 ? end + 3 : xml.length;
  }
  if (xml.startsWith("<?", lt)) {
    const end = xml.indexOf("?>", lt + 2);
    return end >= 0 ? end + 2 : xml.length;
  }
  return null;
}

/**
 * Reads an XML tag header starting at `lt`. Returns `null` if no closing `>` exists
 * in the remainder of the string so callers can break immediately in O(N) time.
 */
export function readXmlTagHeader(xml: string, lt: number): XmlTagHeader | null {
  const gt = findTagOpenEnd(xml, lt);
  if (gt < 0) return null;
  const raw = xml.slice(lt + 1, gt);
  const isClose = raw.startsWith("/");
  const body = isClose ? raw.slice(1) : raw;
  const name = TAG_NAME_RE.exec(body)?.[1] ?? "";
  if (!name) {
    return { name: "", lowerName: "", attrs: "", isClose, selfClosing: false, next: gt + 1 };
  }
  const rest = body.slice(name.length);
  const selfClosing = !isClose && rest.trimEnd().endsWith("/");
  const attrs = selfClosing ? rest.trimEnd().slice(0, -1) : rest;
  return { name, lowerName: name.toLowerCase(), attrs, isClose, selfClosing, next: gt + 1 };
}

function fieldDepthDelta(header: XmlTagHeader): number {
  if (header.lowerName !== "field") return 0;
  if (header.isClose) return -1;
  return header.selfClosing ? 0 : 1;
}

/**
 * Advances through a `<field>` element body until its matching closing `</field>`,
 * tracking nested `<field>` depth in a single O(N) pass. Returns `null` when unclosed.
 */
export function findFieldBodyEnd(
  xml: string,
  bodyStart: number,
): { bodyEnd: number; next: number } | null {
  let depth = 1;
  let i = bodyStart;
  while (i < xml.length) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) return null;
    const skipped = skipSpecialNodeNonThrowing(xml, lt);
    if (skipped !== null) {
      i = skipped;
      continue;
    }
    const header = readXmlTagHeader(xml, lt);
    if (!header) return null;
    depth += fieldDepthDelta(header);
    if (depth === 0) return { bodyEnd: lt, next: header.next };
    i = header.next;
  }
  return null;
}

interface ValueCollector {
  depth: number;
  done: boolean;
  text: string;
}

interface FieldMetaState {
  caption: ValueCollector;
  uiDepth: number;
  fontDepth: number;
  values: Record<(typeof VALUE_PRIORITY)[number], ValueCollector>;
  hasSignature: boolean;
  hasCheckbox: boolean;
  hasChoice: boolean;
  hasDate: boolean;
  hasNumeric: boolean;
}

function makeCollector(): ValueCollector {
  return { depth: 0, done: false, text: "" };
}

function createFieldMetaState(): FieldMetaState {
  return {
    caption: makeCollector(),
    uiDepth: 0,
    fontDepth: 0,
    values: {
      value: makeCollector(),
      text: makeCollector(),
      date: makeCollector(),
      integer: makeCollector(),
      decimal: makeCollector(),
    },
    hasSignature: false,
    hasCheckbox: false,
    hasChoice: false,
    hasDate: false,
    hasNumeric: false,
  };
}

function recordTypeFlag(st: FieldMetaState, tag: string): void {
  if (tag === "signature" || tag === "signatureedit") st.hasSignature = true;
  else if (tag === "checkbutton") st.hasCheckbox = true;
  else if (tag === "choicelist") st.hasChoice = true;
  else if (tag === "datetimeedit" || tag === "date") st.hasDate = true;
  else if (tag === "numericedit" || tag === "integer" || tag === "decimal" || tag === "float") {
    st.hasNumeric = true;
  }
}

function resolveFieldType(st: FieldMetaState): XfaScannedFieldType {
  if (st.hasSignature) return "signature";
  if (st.hasCheckbox) return "checkbox";
  if (st.hasChoice) return "choice";
  if (st.hasDate) return "date";
  if (st.hasNumeric) return "numeric";
  return "text";
}

function appendFieldTextChunk(st: FieldMetaState, chunk: string, isBoundary: boolean): void {
  if (!chunk) return;
  if (st.caption.depth > 0 && !st.caption.done) {
    st.caption.text += isBoundary ? " " : chunk;
    return;
  }
  if (st.uiDepth > 0 || st.fontDepth > 0) return;
  for (const key of VALUE_PRIORITY) {
    const col = st.values[key];
    if (col.depth > 0 && !col.done) {
      col.text += isBoundary ? " " : chunk;
    }
  }
}

function stepCollector(col: ValueCollector, isClose: boolean): void {
  if (isClose) {
    if (col.depth > 0) {
      col.depth -= 1;
      if (col.depth === 0) col.done = true;
    }
  } else if (!col.done) {
    col.depth += 1;
  }
}

function stepFieldMetaTag(st: FieldMetaState, header: XmlTagHeader): void {
  const tag = header.lowerName;
  if (!tag) return;
  if (!header.isClose) recordTypeFlag(st, tag);
  if (header.selfClosing) return;

  if (tag === "caption") {
    stepCollector(st.caption, header.isClose);
    return;
  }
  if (tag === "ui") {
    st.uiDepth = Math.max(0, st.uiDepth + (header.isClose ? -1 : 1));
    return;
  }
  if (tag === "font") {
    st.fontDepth = Math.max(0, st.fontDepth + (header.isClose ? -1 : 1));
    return;
  }
  if (!VALUE_TAGS.has(tag) || st.caption.depth > 0 || st.uiDepth > 0 || st.fontDepth > 0) return;
  stepCollector(st.values[tag as (typeof VALUE_PRIORITY)[number]], header.isClose);
}

function consumeFieldMetaSpecial(body: string, lt: number, st: FieldMetaState): number | null {
  const skipped = skipSpecialNodeNonThrowing(body, lt);
  if (skipped === null) return null;
  if (body.startsWith("<![CDATA[", lt)) {
    const end = body.indexOf("]]>", lt + 9);
    appendFieldTextChunk(st, body.slice(lt + 9, end >= 0 ? end : body.length), false);
  }
  return skipped;
}

function pickInlineValue(st: FieldMetaState): string {
  for (const key of VALUE_PRIORITY) {
    const col = st.values[key];
    if (!col.done) continue;
    const decoded = decodeXmlEntities(col.text).trim();
    if (decoded) return decoded;
  }
  return "";
}

/**
 * Extracts caption, inline default value, and inferred widget type from an XFA `<field>` body
 * in a single linear O(N) pass with no backtracking regexes (#1489).
 */
export function extractXfaFieldMeta(body: string): {
  caption: string;
  inlineValue: string;
  type: XfaScannedFieldType;
} {
  const st = createFieldMetaState();
  let i = 0;
  while (i < body.length) {
    const lt = body.indexOf("<", i);
    if (lt < 0) {
      appendFieldTextChunk(st, body.slice(i), false);
      break;
    }
    if (lt > i) appendFieldTextChunk(st, body.slice(i, lt), false);
    const skipped = consumeFieldMetaSpecial(body, lt, st);
    if (skipped !== null) {
      i = skipped;
      continue;
    }
    const header = readXmlTagHeader(body, lt);
    if (!header) break;
    appendFieldTextChunk(st, " ", true);
    stepFieldMetaTag(st, header);
    i = header.next;
  }

  const caption = st.caption.done ? decodeXmlEntities(st.caption.text).trim() : "";
  return { caption, inlineValue: pickInlineValue(st), type: resolveFieldType(st) };
}

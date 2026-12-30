import { checkPdfDataLimit } from "./pdf-data-limits.js";
import { scanPdfDictEntries } from "./pdf-dict-strip.js";
import { parseIndirectObjects, splitObjectStream } from "./pdf-object-parser.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";
import { pdfHasAcroFormXfa, resolveLatestPdfTrailer } from "./pdf-trailer-resolve.js";
import { findFirstDataElementSpan } from "./xfa-data-span.js";
import {
  findExactIndexedLeaf,
  findMatchingLeavesBySuffix,
  MAX_XFA_VALUES,
  parseXfaDatasetIndex,
  type XfaDatasetIndex,
} from "./xfa-dataset-index.js";
import { extractXfaChoiceOptions, parseXfaFieldGeometry } from "./xfa-template-meta.js";
import {
  extractXfaFieldMeta,
  findFieldBodyEnd,
  readXmlTagHeader,
  skipSpecialNodeNonThrowing,
  type XmlTagHeader,
} from "./xfa-template-scan.js";
import { decodeXmlEntities } from "./xml-entities.js";

export const MAX_XFA_FIELDS = 10_000;
export { MAX_XFA_VALUES };

export type XfaFieldType = "text" | "checkbox" | "choice" | "date" | "numeric" | "signature";

export interface XfaFieldItem {
  name: string;
  caption: string;
  value: string;
  type: XfaFieldType;
  readOnly: true;
  xPt?: number;
  yPt?: number;
  widthPt?: number;
  heightPt?: number;
  pageIndex?: number;
  options?: string[];
}

export interface XfaDocumentResult {
  isXfa: boolean;
  fields: XfaFieldItem[];
  warning?: string;
}

function unescapeXml(raw: string): string {
  return decodeXmlEntities(raw).trim();
}

function readAttrName(attrs: string): string {
  const m = /\bname\s*=\s*"([^"]+)"|\bname\s*=\s*'([^']+)'/i.exec(attrs);
  return unescapeXml(m?.[1] ?? m?.[2] ?? "");
}

interface TemplateField {
  name: string;
  caption: string;
  inlineValue: string;
  type: XfaFieldType;
  indexedPath: string;
  unindexedPath: string;
  xPt?: number;
  yPt?: number;
  widthPt?: number;
  heightPt?: number;
  pageIndex?: number;
  options?: string[];
}

interface SubformFrame {
  name: string;
  index: number;
  childCounts: Map<string, number>;
  offsetX: number;
  offsetY: number;
  hasX: boolean;
  hasY: boolean;
}

function buildTemplateField(
  name: string,
  attrs: string,
  body: string,
  subformStack: readonly SubformFrame[],
  fieldIndex: number,
  pageIndex?: number,
): TemplateField {
  const meta = extractXfaFieldMeta(body);
  const caption = meta.caption || name;
  const namedAncestors = subformStack.filter((s) => s.name.length > 0);
  const indexedPath = [
    ...namedAncestors.map((s) => `${s.name}[${s.index}]`),
    `${name}[${fieldIndex}]`,
  ].join("/");
  const unindexedPath = [...namedAncestors.map((s) => s.name), name].join("/");
  const geom = parseXfaFieldGeometry(attrs, pageIndex);
  const parent = subformStack.at(-1);
  if (parent?.hasX || geom.xPt !== undefined) geom.xPt = (parent?.offsetX ?? 0) + (geom.xPt ?? 0);
  if (parent?.hasY || geom.yPt !== undefined) geom.yPt = (parent?.offsetY ?? 0) + (geom.yPt ?? 0);
  const options = meta.type === "choice" ? extractXfaChoiceOptions(body) : undefined;
  return {
    name,
    caption,
    inlineValue: meta.inlineValue,
    type: meta.type,
    indexedPath,
    unindexedPath,
    ...geom,
    ...(options ? { options } : {}),
  };
}

function pushSubform(
  attrs: string,
  selfClosing: boolean,
  subformStack: SubformFrame[],
  rootCounts: Map<string, number>,
): void {
  const name = readAttrName(attrs);
  const parent = subformStack.at(-1);
  const counts = parent?.childCounts ?? rootCounts;
  const idx = name ? (counts.get(name) ?? 0) : 0;
  if (name) counts.set(name, idx + 1);
  if (selfClosing) return;
  const geom = parseXfaFieldGeometry(attrs);
  subformStack.push({
    name,
    index: idx,
    childCounts: new Map(),
    offsetX: (parent?.offsetX ?? 0) + (geom.xPt ?? 0),
    offsetY: (parent?.offsetY ?? 0) + (geom.yPt ?? 0),
    hasX: Boolean(parent?.hasX) || geom.xPt !== undefined,
    hasY: Boolean(parent?.hasY) || geom.yPt !== undefined,
  });
}

function pushParsedField(
  attrs: string,
  body: string,
  subformStack: readonly SubformFrame[],
  rootCounts: Map<string, number>,
  pageIndex: number | undefined,
  fields: TemplateField[],
): void {
  const name = readAttrName(attrs);
  if (!name) return;
  checkPdfDataLimit("xfa-fields", fields.length + 1, MAX_XFA_FIELDS);
  const counts = subformStack.at(-1)?.childCounts ?? rootCounts;
  const idx = counts.get(name) ?? 0;
  counts.set(name, idx + 1);
  fields.push(buildTemplateField(name, attrs, body, subformStack, idx, pageIndex));
}

function consumeFieldTag(
  xml: string,
  header: { attrs: string; selfClosing: boolean; next: number },
  subformStack: readonly SubformFrame[],
  rootCounts: Map<string, number>,
  pageIndex: number | undefined,
  fields: TemplateField[],
): number | null {
  if (header.selfClosing) return header.next;
  const end = findFieldBodyEnd(xml, header.next);
  if (!end) return null;
  const body = xml.slice(header.next, end.bodyEnd);
  pushParsedField(header.attrs, body, subformStack, rootCounts, pageIndex, fields);
  return end.next;
}

function applyTemplateTag(
  xml: string,
  header: XmlTagHeader,
  state: {
    fields: TemplateField[];
    subformStack: SubformFrame[];
    rootCounts: Map<string, number>;
    pageAreaCount: number;
    explicitPageIndex: number | undefined;
  },
): number | null {
  if (header.lowerName === "field" && !header.isClose) {
    return consumeFieldTag(
      xml,
      header,
      state.subformStack,
      state.rootCounts,
      state.explicitPageIndex,
      state.fields,
    );
  }
  if (header.lowerName === "pagearea" && !header.isClose) {
    state.explicitPageIndex = state.pageAreaCount;
    state.pageAreaCount += 1;
  } else if (header.lowerName === "subform") {
    if (header.isClose) state.subformStack.pop();
    else pushSubform(header.attrs, header.selfClosing, state.subformStack, state.rootCounts);
  }
  return header.next;
}

function parseTemplateFields(xml: string): TemplateField[] {
  const state = {
    fields: [] as TemplateField[],
    subformStack: [] as SubformFrame[],
    rootCounts: new Map<string, number>(),
    pageAreaCount: 0,
    explicitPageIndex: undefined as number | undefined,
  };
  let i = 0;

  while (i < xml.length) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) break;
    const skipped = skipSpecialNodeNonThrowing(xml, lt);
    if (skipped !== null) {
      i = skipped;
      continue;
    }
    const header = readXmlTagHeader(xml, lt);
    if (!header) break;
    const next = applyTemplateTag(xml, header, state);
    if (next === null) break;
    i = next;
  }
  return state.fields;
}

function toFieldItem(tf: TemplateField, value: string): XfaFieldItem {
  const item: XfaFieldItem = {
    name: tf.name,
    caption: tf.caption,
    value,
    type: tf.type,
    readOnly: true,
  };
  if (tf.xPt !== undefined) item.xPt = tf.xPt;
  if (tf.yPt !== undefined) item.yPt = tf.yPt;
  if (tf.widthPt !== undefined) item.widthPt = tf.widthPt;
  if (tf.heightPt !== undefined) item.heightPt = tf.heightPt;
  if (tf.pageIndex !== undefined) item.pageIndex = tf.pageIndex;
  if (tf.options !== undefined) item.options = tf.options;
  return item;
}

interface TemplateFieldCounts {
  byPath: Map<string, number>;
  byName: Map<string, number>;
}

function countTemplateFields(fields: readonly TemplateField[]): TemplateFieldCounts {
  const counts: TemplateFieldCounts = { byPath: new Map(), byName: new Map() };
  for (const field of fields) {
    counts.byPath.set(field.unindexedPath, (counts.byPath.get(field.unindexedPath) ?? 0) + 1);
    counts.byName.set(field.name, (counts.byName.get(field.name) ?? 0) + 1);
  }
  return counts;
}

function resolveTemplateFieldValues(
  tf: TemplateField,
  ds: XfaDatasetIndex,
  counts: TemplateFieldCounts,
  usedLeafPaths: Set<string>,
): { items: XfaFieldItem[]; ambiguous: boolean } {
  // 1. Path match: expand repeating rows when template declares the path once (#520, #1438)
  const pathMatches = findMatchingLeavesBySuffix(tf.unindexedPath, ds);
  if (pathMatches.length > 0) {
    if ((counts.byPath.get(tf.unindexedPath) ?? 0) === 1) {
      for (const leaf of pathMatches) usedLeafPaths.add(leaf.indexedPath);
      return {
        items: pathMatches.map((leaf) => toFieldItem(tf, leaf.value)),
        ambiguous: false,
      };
    }
    const exactIndexed = findExactIndexedLeaf(tf.indexedPath, ds);
    if (exactIndexed) {
      usedLeafPaths.add(exactIndexed.indexedPath);
      return {
        items: [toFieldItem(tf, exactIndexed.value)],
        ambiguous: false,
      };
    }
    return { items: [toFieldItem(tf, "")], ambiguous: true };
  }

  // A leaf name alone cannot identify a group or an occurrence. Only use it when
  // both sides are unique, regardless of the order in which fields are visited.
  if (counts.byName.get(tf.name) !== 1) {
    return { items: [toFieldItem(tf, tf.inlineValue)], ambiguous: false };
  }
  const byLeaf = ds.byLeafName.get(tf.name) ?? [];
  if (byLeaf.length === 1 && byLeaf[0]) {
    usedLeafPaths.add(byLeaf[0].indexedPath);
    return { items: [toFieldItem(tf, byLeaf[0].value)], ambiguous: false };
  }
  if (byLeaf.length > 1) {
    return { items: [toFieldItem(tf, "")], ambiguous: true };
  }

  return { items: [toFieldItem(tf, tf.inlineValue)], ambiguous: false };
}

/** Checks whether raw PDF bytes declare an `/XFA` form stream inside `/AcroForm`. */
export function detectXfaInPdf(pdfBytes: Uint8Array): boolean {
  if (pdfBytes.byteLength === 0) return false;
  if (resolveLatestPdfTrailer(pdfBytes)?.rootObjNum) {
    return pdfHasAcroFormXfa(pdfBytes);
  }
  const byNum = new Map<number, string>();
  const objs = parseIndirectObjects(pdfBytes);
  for (const obj of objs) {
    const sp = splitObjectStream(obj.bodyBytes);
    byNum.set(
      obj.objectNumber,
      decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes),
    );
  }
  for (const dict of byNum.values()) {
    const entries = scanPdfDictEntries(dict);
    const isCatalog = entries.some(
      (e) => e.decodedKey === "/Type" && dict.slice(e.valueStart, e.valueEnd).trim() === "/Catalog",
    );
    if (!isCatalog) continue;
    const acroEntry = entries.find((e) => e.decodedKey === "/AcroForm");
    if (!acroEntry) continue;
    const acroRaw = dict.slice(acroEntry.valueStart, acroEntry.valueEnd).trim();
    const acroRef = /^(\d+)\s+\d+\s+R\b/.exec(acroRaw)?.[1];
    const acroDict = acroRef ? byNum.get(Number.parseInt(acroRef, 10)) : acroRaw;
    if (
      acroDict?.trimStart().startsWith("<<") &&
      scanPdfDictEntries(acroDict).some((e) => e.decodedKey === "/XFA")
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Parses XFA template/dataset XML in linear O(N) time with indexed lookups, subform offset
 * accumulation, explicit empty dataset overrides, and repeating-row binding (#520, #1438, #1489).
 */
export function parseXfaXml(xml: string): XfaDocumentResult {
  const hasLegacyMarker = /<(?:template|xfa:datasets|field)\b/i.test(xml);
  const dataSpan = findFirstDataElementSpan(xml, hasLegacyMarker);
  if (!dataSpan?.namespaced && !hasLegacyMarker) {
    return { isXfa: false, fields: [] };
  }
  const ds = parseXfaDatasetIndex(xml, dataSpan);
  const templateFields = parseTemplateFields(xml);
  const counts = countTemplateFields(templateFields);

  const fields: XfaFieldItem[] = [];
  const usedLeafPaths = new Set<string>();
  const ambiguousNames: string[] = [];

  for (const tf of templateFields) {
    const resolved = resolveTemplateFieldValues(tf, ds, counts, usedLeafPaths);
    checkPdfDataLimit("xfa-fields", fields.length + resolved.items.length, MAX_XFA_FIELDS);
    fields.push(...resolved.items);
    if (resolved.ambiguous) ambiguousNames.push(tf.name);
  }

  for (const leaf of ds.leaves) {
    if (!usedLeafPaths.has(leaf.indexedPath) && leaf.value.length > 0) {
      checkPdfDataLimit("xfa-fields", fields.length + 1, MAX_XFA_FIELDS);
      fields.push({
        name: leaf.leafName,
        caption: leaf.leafName,
        value: leaf.value,
        type: "text",
        readOnly: true,
      });
    }
  }

  const baseWarning =
    "Dynamic XFA forms are displayed in read-only compatibility mode (scripts are disabled).";
  const warning =
    ambiguousNames.length > 0
      ? `${baseWarning} Ambiguous dataset values left blank for: ${[...new Set(ambiguousNames)].join(", ")}.`
      : baseWarning;

  return { isXfa: true, fields, warning };
}

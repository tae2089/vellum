import { decodeRawLatin1 } from "./pdf-raw-latin1.js";
import { extractXfaChoiceOptions, parseXfaFieldGeometry } from "./xfa-template-meta.js";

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

const ENTITY_MAP: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function unescapeXml(raw: string): string {
  return raw
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&([a-zA-Z]+);/g, (full, name: string) => ENTITY_MAP[name] ?? full)
    .trim();
}

function readAttrName(attrs: string): string {
  const m = /\bname\s*=\s*"([^"]+)"|\bname\s*=\s*'([^']+)'/i.exec(attrs);
  return unescapeXml(m?.[1] ?? m?.[2] ?? "");
}

function extractFirstTagText(xml: string, tagPattern: string): string {
  const re = new RegExp(`<${tagPattern}\\b[^>]*>([\\s\\S]*?)</${tagPattern}>`, "i");
  const match = xml.match(re);
  if (!match?.[1]) return "";
  return unescapeXml(match[1].replace(/<[^>]+>/g, " "));
}

function inferXfaFieldType(fieldBody: string): XfaFieldType {
  if (/<(?:signature|signatureEdit)\b/i.test(fieldBody)) return "signature";
  if (/<checkButton\b/i.test(fieldBody)) return "checkbox";
  if (/<choiceList\b/i.test(fieldBody)) return "choice";
  if (/<dateTimeEdit\b/i.test(fieldBody) || /<date\b/i.test(fieldBody)) return "date";
  if (/<numericEdit\b/i.test(fieldBody) || /<(?:integer|decimal|float)\b/i.test(fieldBody)) {
    return "numeric";
  }
  return "text";
}

interface DataLeaf {
  indexedPath: string;
  unindexedPath: string;
  leafName: string;
  value: string;
}

interface DatasetIndex {
  leaves: DataLeaf[];
  byIndexedPath: Map<string, string>;
  byUnindexedPath: Map<string, DataLeaf[]>;
  byLeafName: Map<string, DataLeaf[]>;
}

function pushMapArray<T>(map: Map<string, T[]>, key: string, item: T): void {
  const existing = map.get(key);
  if (existing) existing.push(item);
  else map.set(key, [item]);
}

interface DatasetFrame {
  name: string;
  index: number;
  childCounts: Map<string, number>;
  text: string;
  hasChild: boolean;
}

function recordClosedDataLeaf(
  closed: DatasetFrame,
  stack: readonly DatasetFrame[],
  index: DatasetIndex,
): void {
  if (closed.hasChild) return;
  const val = unescapeXml(closed.text);
  if (!val) return;
  const ancestors = [...stack, closed];
  const indexedPath = ancestors.map((a) => `${a.name}[${a.index}]`).join("/");
  const unindexedPath = ancestors.map((a) => a.name).join("/");
  const leaf: DataLeaf = { indexedPath, unindexedPath, leafName: closed.name, value: val };
  index.leaves.push(leaf);
  index.byIndexedPath.set(indexedPath, val);
  pushMapArray(index.byUnindexedPath, unindexedPath, leaf);
  pushMapArray(index.byLeafName, closed.name, leaf);
}

function pushDatasetFrame(
  tag: string,
  attrs: string,
  stack: DatasetFrame[],
  rootCounts: Map<string, number>,
): void {
  if (attrs.trimEnd().endsWith("/")) return;
  const parent = stack.at(-1);
  if (parent) parent.hasChild = true;
  const counts = parent ? parent.childCounts : rootCounts;
  const idx = counts.get(tag) ?? 0;
  counts.set(tag, idx + 1);
  stack.push({ name: tag, index: idx, childCounts: new Map(), text: "", hasChild: false });
}

function parseDatasetIndex(xml: string): DatasetIndex {
  const index: DatasetIndex = {
    leaves: [],
    byIndexedPath: new Map(),
    byUnindexedPath: new Map(),
    byLeafName: new Map(),
  };
  const dataBlock = xml.match(/<(?:xfa:)?data\b[^>]*>([\s\S]*?)<\/(?:xfa:)?data>/i)?.[1];
  if (!dataBlock) return index;

  const stack: DatasetFrame[] = [];
  const rootCounts = new Map<string, number>();
  const tokenRe = /<(\/)?([\p{L}_:][\p{L}\p{N}_.:-]*)(?=[\s/>])([^>]*)>|([^<]+)/gu;

  for (const m of dataBlock.matchAll(tokenRe)) {
    if (m[4] !== undefined) {
      const top = stack.at(-1);
      if (top) top.text += m[4];
      continue;
    }
    const tag = m[2];
    if (!tag) continue;
    if (m[1] === "/") {
      const closed = stack.pop();
      if (closed && closed.name === tag) recordClosedDataLeaf(closed, stack, index);
    } else {
      pushDatasetFrame(tag, m[3] ?? "", stack, rootCounts);
    }
  }
  return index;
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

function buildTemplateField(
  name: string,
  attrs: string,
  body: string,
  subformStack: readonly { name: string; index: number }[],
  fieldIndex: number,
  pageIndex?: number,
): TemplateField {
  const caption = extractFirstTagText(body, "caption") || name;
  const valueBody = body
    .replace(/<caption\b[^>]*>[\s\S]*?<\/caption>/gi, "")
    .replace(/<ui\b[^>]*>[\s\S]*?<\/ui>/gi, "")
    .replace(/<font\b[^>]*>[\s\S]*?<\/font>/gi, "");
  const inlineValue =
    extractFirstTagText(valueBody, "value") ||
    extractFirstTagText(valueBody, "text") ||
    extractFirstTagText(valueBody, "date") ||
    extractFirstTagText(valueBody, "integer") ||
    extractFirstTagText(valueBody, "decimal");
  const namedAncestors = subformStack.filter((s) => s.name.length > 0);
  const indexedPath = [
    ...namedAncestors.map((s) => `${s.name}[${s.index}]`),
    `${name}[${fieldIndex}]`,
  ].join("/");
  const unindexedPath = [...namedAncestors.map((s) => s.name), name].join("/");
  const geom = parseXfaFieldGeometry(attrs, pageIndex);
  const type = inferXfaFieldType(body);
  const options = type === "choice" ? extractXfaChoiceOptions(body) : undefined;
  return {
    name,
    caption,
    inlineValue,
    type,
    indexedPath,
    unindexedPath,
    ...geom,
    ...(options ? { options } : {}),
  };
}

type SubformFrame = { name: string; index: number; childCounts: Map<string, number> };

function pushSubform(
  attrs: string,
  subformStack: SubformFrame[],
  rootCounts: Map<string, number>,
): void {
  if (attrs.trimEnd().endsWith("/")) return;
  const name = readAttrName(attrs);
  const counts = subformStack.at(-1)?.childCounts ?? rootCounts;
  const idx = name ? (counts.get(name) ?? 0) : 0;
  if (name) counts.set(name, idx + 1);
  subformStack.push({ name, index: idx, childCounts: new Map() });
}

function parseTemplateFields(xml: string): TemplateField[] {
  const fields: TemplateField[] = [];
  const subformStack: SubformFrame[] = [];
  const rootCounts = new Map<string, number>();
  let pageAreaCount = 0;
  let explicitPageIndex: number | undefined;
  const re = /<(\/)?subform\b([^>]*)>|<pageArea\b[^>]*>|<field\b([^>]*)>([\s\S]*?)<\/field>/gi;

  for (const m of xml.matchAll(re)) {
    if (m[3] !== undefined && m[4] !== undefined) {
      const name = readAttrName(m[3]);
      if (!name) continue;
      const counts = subformStack.at(-1)?.childCounts ?? rootCounts;
      const idx = counts.get(name) ?? 0;
      counts.set(name, idx + 1);
      fields.push(buildTemplateField(name, m[3], m[4], subformStack, idx, explicitPageIndex));
    } else if (m[0]?.toLowerCase().startsWith("<pagearea")) {
      explicitPageIndex = pageAreaCount;
      pageAreaCount += 1;
    } else if (m[1] === "/") {
      subformStack.pop();
    } else {
      pushSubform(m[2] ?? "", subformStack, rootCounts);
    }
  }
  return fields;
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

function findMatchingLeavesBySuffix(templatePath: string, ds: DatasetIndex): DataLeaf[] {
  const exact = ds.byUnindexedPath.get(templatePath);
  if (exact && exact.length > 0) return exact;
  const suffix = `/${templatePath}`;
  return ds.leaves.filter((leaf) => leaf.unindexedPath.endsWith(suffix));
}

function resolveTemplateFieldValues(
  tf: TemplateField,
  ds: DatasetIndex,
  templatePathCount: Map<string, number>,
  usedLeafPaths: Set<string>,
): { items: XfaFieldItem[]; ambiguous: boolean } {
  // 1. Exact indexed path match (e.g. row[0]/item[0])
  const exactIndexed =
    ds.byIndexedPath.get(tf.indexedPath) !== undefined
      ? ds.leaves.find((l) => l.indexedPath === tf.indexedPath)
      : ds.leaves.find((l) => l.indexedPath.endsWith(`/${tf.indexedPath}`));
  if (exactIndexed) {
    usedLeafPaths.add(exactIndexed.indexedPath);
    return {
      items: [toFieldItem(tf, exactIndexed.value)],
      ambiguous: false,
    };
  }

  // 2. Unindexed path / repeating row expansion when template declares row/item once (#520)
  const pathMatches = findMatchingLeavesBySuffix(tf.unindexedPath, ds);
  if (pathMatches.length > 0) {
    if ((templatePathCount.get(tf.unindexedPath) ?? 0) === 1) {
      for (const leaf of pathMatches) usedLeafPaths.add(leaf.indexedPath);
      return {
        items: pathMatches.map((leaf) => toFieldItem(tf, leaf.value)),
        ambiguous: false,
      };
    }
    return {
      items: [toFieldItem(tf, "")],
      ambiguous: true,
    };
  }

  // 3. Unique leaf-name fallback (if multiple share the leaf name, flag ambiguity instead of overwriting)
  const byLeaf = ds.byLeafName.get(tf.name) ?? [];
  if (byLeaf.length === 1 && byLeaf[0]) {
    usedLeafPaths.add(byLeaf[0].indexedPath);
    return {
      items: [toFieldItem(tf, byLeaf[0].value)],
      ambiguous: false,
    };
  }
  if (byLeaf.length > 1) {
    return {
      items: [toFieldItem(tf, "")],
      ambiguous: true,
    };
  }

  return {
    items: [toFieldItem(tf, tf.inlineValue)],
    ambiguous: false,
  };
}

/** Checks whether raw PDF bytes declare an `/XFA` form stream inside `/AcroForm`. */
export function detectXfaInPdf(pdfBytes: Uint8Array): boolean {
  const latin1 = decodeRawLatin1(pdfBytes);
  return /\/XFA\s*(?:\[|\d+\s+\d+\s+R)/.test(latin1);
}

/**
 * Parses XFA template/dataset XML using path-aware matching so repeating rows retain
 * distinct values and ambiguous dataset bindings are flagged instead of overwritten (#520).
 */
export function parseXfaXml(xml: string): XfaDocumentResult {
  if (!xml || !/<(?:template|xfa:datasets|field)\b/i.test(xml)) {
    return { isXfa: false, fields: [] };
  }
  const ds = parseDatasetIndex(xml);
  const templateFields = parseTemplateFields(xml);
  const templatePathCount = new Map<string, number>();
  for (const tf of templateFields) {
    templatePathCount.set(tf.unindexedPath, (templatePathCount.get(tf.unindexedPath) ?? 0) + 1);
  }

  const fields: XfaFieldItem[] = [];
  const usedLeafPaths = new Set<string>();
  const ambiguousNames: string[] = [];

  for (const tf of templateFields) {
    const resolved = resolveTemplateFieldValues(tf, ds, templatePathCount, usedLeafPaths);
    fields.push(...resolved.items);
    if (resolved.ambiguous) ambiguousNames.push(tf.name);
  }

  for (const leaf of ds.leaves) {
    if (!usedLeafPaths.has(leaf.indexedPath)) {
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

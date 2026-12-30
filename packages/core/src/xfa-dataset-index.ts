import { checkPdfDataLimit } from "./pdf-data-limits.js";
import type { XfaDataElementSpan } from "./xfa-data-span.js";
import { tokenizeXfaDataBlock } from "./xfa-xml-scan.js";
import { decodeXmlEntities } from "./xml-entities.js";

export const MAX_XFA_VALUES = 10_000;
const MAX_XFA_SUFFIX_DEPTH = 8;

export interface XfaDataLeaf {
  indexedPath: string;
  unindexedPath: string;
  leafName: string;
  value: string;
}

export interface XfaDatasetIndex {
  leaves: XfaDataLeaf[];
  byIndexedPath: Map<string, XfaDataLeaf>;
  byIndexedSuffix: Map<string, XfaDataLeaf[]>;
  byUnindexedPath: Map<string, XfaDataLeaf[]>;
  byUnindexedSuffix: Map<string, XfaDataLeaf[]>;
  byLeafName: Map<string, XfaDataLeaf[]>;
}

interface PathSegment {
  name: string;
  index: number;
}

interface DatasetFrame extends PathSegment {
  childCounts: Map<string, number>;
  text: string;
  hasChild: boolean;
}

function pushMapArray<T>(map: Map<string, T[]>, key: string, item: T): void {
  const existing = map.get(key);
  if (existing) existing.push(item);
  else map.set(key, [item]);
}

function indexLeafSuffixes(
  ancestors: readonly PathSegment[],
  leaf: XfaDataLeaf,
  index: XfaDatasetIndex,
): void {
  let indSuffix = "";
  let unindSuffix = "";
  const stopAt = Math.max(1, ancestors.length - MAX_XFA_SUFFIX_DEPTH);
  for (let i = ancestors.length - 1; i >= stopAt; i--) {
    const seg = ancestors[i];
    if (!seg) continue;
    indSuffix = indSuffix ? `${seg.name}[${seg.index}]/${indSuffix}` : `${seg.name}[${seg.index}]`;
    unindSuffix = unindSuffix ? `${seg.name}/${unindSuffix}` : seg.name;
    pushMapArray(index.byIndexedSuffix, indSuffix, leaf);
    pushMapArray(index.byUnindexedSuffix, unindSuffix, leaf);
  }
}

function recordDataLeaf(
  ancestors: readonly PathSegment[],
  leafName: string,
  val: string,
  index: XfaDatasetIndex,
): void {
  checkPdfDataLimit("xfa-values", index.leaves.length + 1, MAX_XFA_VALUES);
  const indexedPath = ancestors.map((a) => `${a.name}[${a.index}]`).join("/");
  const unindexedPath = ancestors.map((a) => a.name).join("/");
  const leaf: XfaDataLeaf = { indexedPath, unindexedPath, leafName, value: val };
  index.leaves.push(leaf);
  index.byIndexedPath.set(indexedPath, leaf);
  pushMapArray(index.byUnindexedPath, unindexedPath, leaf);
  pushMapArray(index.byLeafName, leafName, leaf);
  indexLeafSuffixes(ancestors, leaf, index);
}

function recordClosedDataLeaf(
  closed: DatasetFrame,
  stack: readonly DatasetFrame[],
  index: XfaDatasetIndex,
): void {
  if (closed.hasChild) return;
  const val = decodeXmlEntities(closed.text).trim();
  recordDataLeaf([...stack, closed], closed.name, val, index);
}

function pushDatasetFrame(
  tag: string,
  attrs: string,
  stack: DatasetFrame[],
  rootCounts: Map<string, number>,
  index: XfaDatasetIndex,
): void {
  const parent = stack.at(-1);
  if (parent) parent.hasChild = true;
  const counts = parent ? parent.childCounts : rootCounts;
  const idx = counts.get(tag) ?? 0;
  counts.set(tag, idx + 1);
  if (attrs.trimEnd().endsWith("/")) {
    recordDataLeaf([...stack, { name: tag, index: idx }], tag, "", index);
    return;
  }
  stack.push({ name: tag, index: idx, childCounts: new Map(), text: "", hasChild: false });
}

/**
 * Parses `<xfa:data>`/`<data>` into O(1) lookup maps keyed by exact path, bounded trailing
 * suffix, and leaf name while retaining explicit empty leaf values (#1438, #1489).
 */
export function parseXfaDatasetIndex(
  xml: string,
  span: XfaDataElementSpan | null,
): XfaDatasetIndex {
  const index: XfaDatasetIndex = {
    leaves: [],
    byIndexedPath: new Map(),
    byIndexedSuffix: new Map(),
    byUnindexedPath: new Map(),
    byUnindexedSuffix: new Map(),
    byLeafName: new Map(),
  };
  const stack: DatasetFrame[] = [];
  const rootCounts = new Map<string, number>();
  for (const tok of tokenizeXfaDataBlock(xml, span)) {
    if (tok.kind === "text") {
      const top = stack.at(-1);
      if (top) top.text += tok.value;
    } else if (tok.kind === "close") {
      const closed = stack.pop();
      if (closed && closed.name === tok.tag) recordClosedDataLeaf(closed, stack, index);
    } else {
      pushDatasetFrame(tok.tag, tok.attrs, stack, rootCounts, index);
    }
  }
  return index;
}

/** Looks up dataset leaves matching `templatePath` by exact unindexed path or bounded suffix in O(1). */
export function findMatchingLeavesBySuffix(
  templatePath: string,
  ds: XfaDatasetIndex,
): XfaDataLeaf[] {
  const exact = ds.byUnindexedPath.get(templatePath);
  if (exact && exact.length > 0) return exact;
  return ds.byUnindexedSuffix.get(templatePath) ?? [];
}

/** Looks up a single dataset leaf matching `indexedPath` by exact path or unique bounded suffix in O(1). */
export function findExactIndexedLeaf(
  indexedPath: string,
  ds: XfaDatasetIndex,
): XfaDataLeaf | undefined {
  const exact = ds.byIndexedPath.get(indexedPath);
  if (exact) return exact;
  const suffixMatches = ds.byIndexedSuffix.get(indexedPath);
  return suffixMatches && suffixMatches.length === 1 ? suffixMatches[0] : undefined;
}

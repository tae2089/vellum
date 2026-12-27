import { VellumError } from "../errors.js";
import { skipPdfValue } from "../pdf-dict-strip.js";
import { decodeRawLatin1 } from "../pdf-raw-latin1.js";
import { scanPdfReferences } from "../pdf-reference-scan.js";
import { decodePdfStringFull } from "../pdf-string-decode.js";
import { MAX_PDF_TREE_DEPTH } from "../pdf-traversal.js";

export const MAX_FORM_FIELD_NAME_DEPTH = MAX_PDF_TREE_DEPTH;

export const FORM_SCRUB_KEYS = ["/V", "/DV", "/RV", "/AS", "/AP"] as const;
export const FORM_VALUE_KEYS = ["/V", "/DV", "/RV"] as const;

export interface FormFieldNameResolveStats {
  visitedNodes: number;
  cacheHits: number;
  resolvedFields: number;
}

export interface FieldNodeMeta {
  text: string;
  localName: string | null;
  parentObjNum: number | null;
}

function isPdfDelimiterOrSpace(ch: string | undefined): boolean {
  return ch === undefined || /[\s/<>[\]()]/.test(ch);
}

function findDictEntryValueSlice(text: string, key: string): string | null {
  let i = 0;
  while (i < text.length) {
    if (text[i] === "(") {
      i = skipPdfValue(text, i);
      continue;
    }
    if (
      text.startsWith(key, i) &&
      (i === 0 || isPdfDelimiterOrSpace(text[i - 1])) &&
      isPdfDelimiterOrSpace(text[i + key.length])
    ) {
      const start = i + key.length;
      const end = skipPdfValue(text, start);
      return text.slice(start, end).trim();
    }
    i += 1;
  }
  return null;
}

/**
 * Extracts a field's local `/T` name supporting literal strings (with escapes/nested parens),
 * hex strings (including UTF-16BE Korean names), and indirect `/T N G R` string objects (#1559).
 */
export function extractLocalFieldName(
  dictText: string,
  byNum: ReadonlyMap<number, string>,
): string | null {
  const raw = findDictEntryValueSlice(dictText, "/T");
  if (!raw) return null;
  const ref = /^(\d+)\s+\d+\s+R$/.exec(raw)?.[1];
  const target = ref ? (byNum.get(Number.parseInt(ref, 10))?.trim() ?? "") : raw;
  if (!target.startsWith("(") && !target.startsWith("<")) return null;
  const decoded = decodePdfStringFull(target);
  return decoded.ok ? decoded.value : null;
}

/** Builds a field metadata graph from indirect objects, filling missing `/Parent` links from `/Kids`. */
export function buildFieldMetaMap(
  objects: readonly { objectNumber: number; bodyBytes: Uint8Array }[],
): Map<number, FieldNodeMeta> {
  const byNum = new Map<number, string>();
  for (const obj of objects) {
    byNum.set(obj.objectNumber, decodeRawLatin1(obj.bodyBytes));
  }
  const map = new Map<number, FieldNodeMeta>();
  for (const obj of objects) {
    const text = byNum.get(obj.objectNumber) ?? "";
    const parentRef = /\/Parent\s+(\d+)\s+\d+\s+R/.exec(text)?.[1];
    map.set(obj.objectNumber, {
      text,
      localName: extractLocalFieldName(text, byNum),
      parentObjNum: parentRef ? Number.parseInt(parentRef, 10) : null,
    });
  }
  for (const [objNum, meta] of map) {
    const kids = /\/Kids\s*\[([\s\S]*?)\]/.exec(meta.text)?.[1];
    if (!kids) continue;
    for (const { objectNumber } of scanPdfReferences(kids)) {
      const child = map.get(objectNumber);
      if (child && child.parentObjNum === null) child.parentObjNum = objNum;
    }
  }
  return map;
}

interface ResolvedNode {
  name: string;
  depth: number;
}

function assertWithinFieldDepth(objNum: number, depth: number, maxDepth: number): void {
  if (depth > maxDepth) {
    throw new VellumError(
      "PDF_STRUCTURE_LIMIT_EXCEEDED",
      `AcroForm field nesting exceeded depth limit (${maxDepth}) while resolving object ${objNum}.`,
      { details: { objectNumber: objNum, limit: maxDepth, depth, kind: "depth" } },
    );
  }
}

function collectAncestorChain(
  objNum: number,
  metaMap: ReadonlyMap<number, FieldNodeMeta>,
  cache: ReadonlyMap<number, ResolvedNode>,
  maxDepth: number,
  stats?: FormFieldNameResolveStats,
): { chain: number[]; baseName: string; baseDepth: number } {
  const chain: number[] = [];
  const inChain = new Set<number>();
  let cur: number | null = objNum;
  let baseName = "";
  let baseDepth = 0;

  while (cur !== null) {
    const hit = cache.get(cur);
    if (hit) {
      if (stats) stats.cacheHits += 1;
      baseName = hit.name;
      baseDepth = hit.depth;
      break;
    }
    if (inChain.has(cur)) {
      throw new VellumError(
        "PDF_STRUCTURE_LIMIT_EXCEEDED",
        `Cycle detected while resolving AcroForm field name for object ${cur}.`,
        { details: { objectNumber: cur, kind: "cycle" } },
      );
    }
    const node = metaMap.get(cur);
    if (!node) break;
    assertWithinFieldDepth(objNum, chain.length + 1, maxDepth);
    inChain.add(cur);
    chain.push(cur);
    cur = node.parentObjNum;
  }
  assertWithinFieldDepth(objNum, baseDepth + chain.length, maxDepth);
  return { chain, baseName, baseDepth };
}

function populateResolvedChain(
  chain: readonly number[],
  baseName: string,
  baseDepth: number,
  metaMap: ReadonlyMap<number, FieldNodeMeta>,
  cache: Map<number, ResolvedNode>,
  stats?: FormFieldNameResolveStats,
): string {
  let currentName = baseName;
  let currentDepth = baseDepth;
  for (let i = chain.length - 1; i >= 0; i--) {
    const id = chain[i];
    if (id === undefined) continue;
    if (stats) stats.visitedNodes += 1;
    const localName = metaMap.get(id)?.localName ?? null;
    currentDepth += 1;
    if (localName) {
      currentName = currentName ? `${currentName}.${localName}` : localName;
    }
    cache.set(id, { name: currentName, depth: currentDepth });
  }
  return currentName;
}

/**
 * Memoized, iterative field-name resolver with nesting depth enforcement, cycle detection,
 * and deterministic work counters (#1723). Ensures 2x fields scales linearly (~2x work).
 */
export function createFieldNameResolver(
  metaMap: ReadonlyMap<number, FieldNodeMeta>,
  maxDepth = MAX_FORM_FIELD_NAME_DEPTH,
  stats?: FormFieldNameResolveStats,
): (objNum: number) => string {
  const cache = new Map<number, ResolvedNode>();

  return (objNum: number): string => {
    if (stats) stats.resolvedFields += 1;
    const cached = cache.get(objNum);
    if (cached) {
      if (stats) stats.cacheHits += 1;
      return cached.name;
    }
    const { chain, baseName, baseDepth } = collectAncestorChain(
      objNum,
      metaMap,
      cache,
      maxDepth,
      stats,
    );
    return populateResolvedChain(chain, baseName, baseDepth, metaMap, cache, stats);
  };
}

/** Extracts indirect object numbers referenced by `/V`, `/DV`, `/RV`, or `/AP` entries on a field dict. */
export function collectFieldEntryRefs(
  dictText: string,
  keys: readonly string[],
): { valueRefs: number[]; allRefs: number[] } {
  const valueRefs: number[] = [];
  const allRefs: number[] = [];
  for (const key of keys) {
    const slice = findDictEntryValueSlice(dictText, key);
    if (!slice) continue;
    const refs = Array.from(scanPdfReferences(slice), (r) => r.objectNumber);
    allRefs.push(...refs);
    if (key === "/V" || key === "/DV" || key === "/RV") {
      valueRefs.push(...refs);
    }
  }
  return { valueRefs, allRefs };
}

function expandCandidateRefs(
  metaMap: ReadonlyMap<number, FieldNodeMeta>,
  matchedObjNums: ReadonlySet<number>,
  seedRefs: ReadonlySet<number>,
): Set<number> {
  const candidates = new Set<number>(seedRefs);
  const queue = [...seedRefs];
  while (queue.length > 0) {
    const cur = queue.pop();
    if (cur === undefined) continue;
    const body = metaMap.get(cur)?.text ?? "";
    for (const { objectNumber } of scanPdfReferences(body)) {
      if (!matchedObjNums.has(objectNumber) && !candidates.has(objectNumber)) {
        candidates.add(objectNumber);
        queue.push(objectNumber);
      }
    }
  }
  return candidates;
}

/**
 * Expands indirect object references originating from masked fields' `/AP` or `/V` dicts
 * while excluding any object still referenced by an unmasked object (#1559).
 */
export function computeExclusiveScrubObjects(
  objects: readonly { objectNumber: number; bodyBytes: Uint8Array }[],
  metaMap: ReadonlyMap<number, FieldNodeMeta>,
  matchedObjNums: ReadonlySet<number>,
  seedRefs: ReadonlySet<number>,
): Set<number> {
  if (seedRefs.size === 0) return new Set<number>();
  const candidates = expandCandidateRefs(metaMap, matchedObjNums, seedRefs);
  const externalRefs = new Set<number>();
  for (const obj of objects) {
    if (matchedObjNums.has(obj.objectNumber) || candidates.has(obj.objectNumber)) continue;
    const text = metaMap.get(obj.objectNumber)?.text ?? "";
    for (const { objectNumber } of scanPdfReferences(text)) {
      externalRefs.add(objectNumber);
    }
  }
  const exclusive = new Set<number>();
  for (const id of candidates) {
    if (!externalRefs.has(id) && metaMap.has(id)) exclusive.add(id);
  }
  return exclusive;
}

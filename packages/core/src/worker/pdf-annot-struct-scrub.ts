import { scanPdfDictEntries, skipPdfValue, stripBalancedPdfDictEntry } from "../pdf-dict-strip.js";
import { scanPdfReferences } from "../pdf-reference-scan.js";
import { extractRefObjNum, type ParsedAnnotNode } from "./pdf-annot-redact-parse.js";

const ANNOT_SUBTYPE_RE =
  /\/Subtype\s*\/(?:Link|Text|FreeText|Line|Square|Circle|Polygon|PolyLine|Highlight|Underline|Squiggly|StrikeOut|Stamp|Caret|Ink|Popup|FileAttachment|Sound|Movie|Screen|Widget|PrinterMark|TrapNet|Watermark|3D|Redact)\b/;

function parseSingleRef(raw: string): number | null {
  const m = /^(\d+)\s+\d+\s+R$/.exec(raw.trim());
  return m?.[1] ? Number.parseInt(m[1], 10) : null;
}

function collectArrayRefs(
  raw: string,
  nodeMap: ReadonlyMap<number, ParsedAnnotNode>,
  out: Set<number>,
): void {
  const trimmed = raw.trim();
  const body = trimmed.startsWith("[")
    ? trimmed
    : (nodeMap.get(parseSingleRef(trimmed) ?? -1)?.dict ?? "");
  for (const { objectNumber } of scanPdfReferences(body)) out.add(objectNumber);
}

function isLiveLinkedNode(
  objNum: number,
  node: ParsedAnnotNode,
  live: ReadonlySet<number>,
): boolean {
  if (live.has(objNum)) return false;
  return (
    (node.isPopup && node.parentObjNum !== null && live.has(node.parentObjNum)) ||
    (node.irtObjNum !== null && live.has(node.irtObjNum))
  );
}

function expandLiveAnnots(nodeMap: ReadonlyMap<number, ParsedAnnotNode>, live: Set<number>): void {
  let changed = true;
  while (changed) {
    changed = false;
    for (const [objNum, node] of nodeMap) {
      if (live.has(objNum) && node.popupObjNum !== null && !live.has(node.popupObjNum)) {
        live.add(node.popupObjNum);
        changed = true;
      }
      if (isLiveLinkedNode(objNum, node, live)) {
        live.add(objNum);
        changed = true;
      }
    }
  }
}

function collectLiveFormFieldObjNums(
  nodeMap: ReadonlyMap<number, ParsedAnnotNode>,
  live: Set<number>,
): void {
  const queue: number[] = [];
  for (const node of nodeMap.values()) {
    const fields = scanPdfDictEntries(node.dict).find((e) => e.decodedKey === "/Fields");
    if (!fields) continue;
    const refs = new Set<number>();
    collectArrayRefs(node.dict.slice(fields.valueStart, fields.valueEnd), nodeMap, refs);
    for (const id of refs) queue.push(id);
  }
  while (queue.length > 0) {
    const id = queue.pop();
    if (id === undefined || live.has(id)) continue;
    live.add(id);
    const node = nodeMap.get(id);
    if (!node) continue;
    const kids = scanPdfDictEntries(node.dict).find((e) => e.decodedKey === "/Kids");
    if (!kids) continue;
    const childRefs = new Set<number>();
    collectArrayRefs(node.dict.slice(kids.valueStart, kids.valueEnd), nodeMap, childRefs);
    for (const c of childRefs) queue.push(c);
  }
}

/** Collects every annotation object number currently referenced by any live `/Type /Page /Annots` or `/AcroForm /Fields` entry. */
export function collectLivePageAnnotObjNums(
  nodeMap: ReadonlyMap<number, ParsedAnnotNode>,
): Set<number> {
  const live = new Set<number>();
  for (const node of nodeMap.values()) {
    if (!/\/Type\s*\/Page\b/.test(node.dict) || /\/Type\s*\/Pages\b/.test(node.dict)) continue;
    const annots = scanPdfDictEntries(node.dict).find((e) => e.decodedKey === "/Annots");
    if (annots)
      collectArrayRefs(node.dict.slice(annots.valueStart, annots.valueEnd), nodeMap, live);
  }
  collectLiveFormFieldObjNums(nodeMap, live);
  expandLiveAnnots(nodeMap, live);
  return live;
}

function isDetachedAnnotCandidate(dict: string): boolean {
  if (/\/Type\s*\/Annot\b/.test(dict)) return true;
  if (!ANNOT_SUBTYPE_RE.test(dict)) return false;
  return !(/\/Kids\b/.test(dict) && !/\/Subtype\b/.test(dict) && !/\/Rect\b/.test(dict));
}

export interface StructScrubOwners {
  removedStructParents: Set<number>;
  parentTreeArrayIds: Set<number>;
  structKArrayIds: Set<number>;
}

function collectStandaloneObjrs(
  nodeMap: ReadonlyMap<number, ParsedAnnotNode>,
  removedObjNums: Set<number>,
): void {
  if (removedObjNums.size === 0) return;
  for (const [objNum, node] of nodeMap) {
    const isStandaloneObjr = scanPdfDictEntries(node.dict).some(
      (e) =>
        e.decodedKey === "/Type" && node.dict.slice(e.valueStart, e.valueEnd).trim() === "/OBJR",
    );
    if (!isStandaloneObjr) continue;
    const ref = extractRefObjNum(node.dict, "/Obj");
    if (ref !== null && removedObjNums.has(ref)) removedObjNums.add(objNum);
  }
}

function collectStructOwners(
  nodeMap: ReadonlyMap<number, ParsedAnnotNode>,
  removedObjNums: ReadonlySet<number>,
): StructScrubOwners {
  const removedStructParents = new Set<number>();
  for (const id of removedObjNums) {
    const m = /\/StructParent\s+(\d+)\b/.exec(nodeMap.get(id)?.dict ?? "");
    if (m?.[1]) removedStructParents.add(Number.parseInt(m[1], 10));
  }
  const parentTreeArrayIds = new Set<number>();
  const structKArrayIds = new Set<number>();
  for (const node of nodeMap.values()) {
    const numsRef = extractRefObjNum(node.dict, "/Nums");
    if (numsRef !== null) parentTreeArrayIds.add(numsRef);
    const kRef = extractRefObjNum(node.dict, "/K");
    if (kRef !== null) structKArrayIds.add(kRef);
  }
  return { removedStructParents, parentTreeArrayIds, structKArrayIds };
}

/**
 * Adds detached annotation objects (e.g. nameless Chrome `/Subtype /Link` removed from
 * `/Page /Annots` while still referenced by `/StructElem /OBJR` / `/ParentTree`) and standalone
 * `/OBJR` objects pointing at removed annotations into `removedObjNums` (#3958).
 */
export function collectDetachedAnnotAndObjrTargets(
  nodeMap: ReadonlyMap<number, ParsedAnnotNode>,
  removedObjNums: Set<number>,
  pruneUnreachable: boolean,
  expandLinked: (map: ReadonlyMap<number, ParsedAnnotNode>, removed: Set<number>) => void,
): StructScrubOwners {
  if (pruneUnreachable) {
    const live = collectLivePageAnnotObjNums(nodeMap);
    for (const [objNum, node] of nodeMap) {
      if (!live.has(objNum) && isDetachedAnnotCandidate(node.dict)) removedObjNums.add(objNum);
    }
    expandLinked(nodeMap, removedObjNums);
  }
  collectStandaloneObjrs(nodeMap, removedObjNums);
  return collectStructOwners(nodeMap, removedObjNums);
}

function splitBalancedArrayItems(arrayText: string): string[] | null {
  const trimmed = arrayText.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return null;
  const inner = trimmed.slice(1, -1);
  const items: string[] = [];
  let i = 0;
  while (i < inner.length) {
    while (i < inner.length && /\s/.test(inner[i] ?? "")) i += 1;
    if (i >= inner.length) break;
    const end = skipPdfValue(inner, i);
    if (end <= i) break;
    items.push(inner.slice(i, end).trim());
    i = end;
  }
  return items;
}

function shouldDropKItem(item: string, removedObjNums: ReadonlySet<number>): boolean {
  const single = parseSingleRef(item);
  if (single !== null) return removedObjNums.has(single);
  if (item.startsWith("<<") && /\/OBJR\b/.test(item)) {
    const objRef = extractRefObjNum(item, "/Obj");
    return objRef !== null && removedObjNums.has(objRef);
  }
  return false;
}

function filterKArray(arrayText: string, removedObjNums: ReadonlySet<number>): string | null {
  const items = splitBalancedArrayItems(arrayText);
  if (!items) return arrayText;
  const kept = items.filter((item) => !shouldDropKItem(item, removedObjNums));
  if (kept.length === items.length) return arrayText;
  return kept.length === 0 ? null : `[ ${kept.join(" ")} ]`;
}

function shouldDropNumsPair(
  keyTok: string,
  valTok: string,
  removedObjNums: ReadonlySet<number>,
  removedStructParents: ReadonlySet<number>,
): boolean {
  const intKey = /^\d+$/.test(keyTok) ? Number.parseInt(keyTok, 10) : null;
  if (intKey !== null && removedStructParents.has(intKey)) return true;
  const singleRef = parseSingleRef(valTok);
  return singleRef !== null && removedObjNums.has(singleRef);
}

function filterNumsArray(
  arrayText: string,
  removedObjNums: ReadonlySet<number>,
  removedStructParents: ReadonlySet<number>,
): string | null {
  const items = splitBalancedArrayItems(arrayText);
  if (!items) return arrayText;
  const kept: string[] = [];
  let changed = false;
  for (let i = 0; i + 1 < items.length; i += 2) {
    const keyTok = items[i] ?? "";
    const valTok = items[i + 1] ?? "";
    if (shouldDropNumsPair(keyTok, valTok, removedObjNums, removedStructParents)) {
      changed = true;
      continue;
    }
    const nextVal = valTok.startsWith("[") ? filterKArray(valTok, removedObjNums) : valTok;
    if (nextVal !== valTok) changed = true;
    if (nextVal !== null) kept.push(keyTok, nextVal);
  }
  return changed ? `[ ${kept.join(" ")} ]` : arrayText;
}

function replaceDictKeyValue(dict: string, key: string, replacement: string | null): string {
  const entry = scanPdfDictEntries(dict).find((e) => e.decodedKey === key);
  if (!entry) return dict;
  if (replacement === null) return stripBalancedPdfDictEntry(dict, key).text;
  return dict.slice(0, entry.valueStart) + replacement + dict.slice(entry.valueEnd);
}

function scrubKField(dict: string, removedObjNums: ReadonlySet<number>): string {
  const kEntry = scanPdfDictEntries(dict).find((e) => e.decodedKey === "/K");
  if (!kEntry) return dict;
  const val = dict.slice(kEntry.valueStart, kEntry.valueEnd).trim();
  if (val.startsWith("[")) {
    const filtered = filterKArray(val, removedObjNums);
    return filtered !== val ? replaceDictKeyValue(dict, "/K", filtered) : dict;
  }
  return shouldDropKItem(val, removedObjNums) ? stripBalancedPdfDictEntry(dict, "/K").text : dict;
}

function scrubNumsField(
  dict: string,
  removedObjNums: ReadonlySet<number>,
  removedStructParents: ReadonlySet<number>,
): string {
  const numsEntry = scanPdfDictEntries(dict).find((e) => e.decodedKey === "/Nums");
  if (!numsEntry) return dict;
  const val = dict.slice(numsEntry.valueStart, numsEntry.valueEnd).trim();
  if (!val.startsWith("[")) return dict;
  const filtered = filterNumsArray(val, removedObjNums, removedStructParents);
  return filtered !== val ? replaceDictKeyValue(dict, "/Nums", filtered ?? "[ ]") : dict;
}

/**
 * Removes dangling `/OBJR` references inside `/StructElem /K` and matching keys/refs inside
 * `/ParentTree /Nums` while leaving sibling links and accessibility structure intact (#3958).
 */
export function scrubStructElemAndParentTreeRefs(
  dict: string,
  objectNumber: number,
  removedObjNums: ReadonlySet<number>,
  owners: StructScrubOwners,
): string {
  if (removedObjNums.size === 0 && owners.removedStructParents.size === 0) return dict;
  let out = scrubKField(dict, removedObjNums);
  if (owners.structKArrayIds.has(objectNumber) && out.trim().startsWith("[")) {
    out = filterKArray(out, removedObjNums) ?? "[ ]";
  }
  out = scrubNumsField(out, removedObjNums, owners.removedStructParents);
  if (owners.parentTreeArrayIds.has(objectNumber) && out.trim().startsWith("[")) {
    out = filterNumsArray(out, removedObjNums, owners.removedStructParents) ?? "[ ]";
  }
  return out;
}

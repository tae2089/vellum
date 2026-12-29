import { scanPdfDictEntries, stripBalancedPdfDictEntry } from "../pdf-dict-strip.js";
import { encodeRawLatin1 } from "../pdf-raw-latin1.js";
import { decodePdfName } from "./pdf-type3-stream-tokenizer.js";

export function filterEncodingDifferences(
  diffsRaw: string,
  usedCodes: ReadonlySet<number>,
): { keepNames: Set<string>; keptDiffs: string[] } {
  const keepNames = new Set<string>();
  const keptDiffs: string[] = [];
  let code = 0;
  let lastEmitted = -2;
  for (const m of diffsRaw
    .slice(1, diffsRaw.lastIndexOf("]"))
    .matchAll(/(\d+)|(\/[^\s/<>[\]()%]+)/g)) {
    if (m[1]) {
      code = Number.parseInt(m[1], 10);
      continue;
    }
    if (!m[2]) continue;
    const c = code++;
    if (!usedCodes.has(c)) continue;
    keepNames.add(decodePdfName(m[2].slice(1)));
    if (c !== lastEmitted + 1) keptDiffs.push(String(c));
    keptDiffs.push(m[2]);
    lastEmitted = c;
  }
  return { keepNames, keptDiffs };
}

export function writeDictOrInline(
  hostDict: string,
  key: "/Encoding" | "/CharProcs",
  ref: number | null,
  nextSub: string,
  objMap: Map<number, string>,
  rawObjMap: Map<number, Uint8Array>,
): string {
  if (ref !== null) {
    objMap.set(ref, nextSub);
    rawObjMap.set(ref, encodeRawLatin1(nextSub));
    return hostDict;
  }
  return stripBalancedPdfDictEntry(hostDict, key).text.replace(/>>\s*$/, ` ${key} ${nextSub} >>`);
}

const parseRefNum = (raw: string | undefined): number | null => {
  const m = /^(\d+)\s+\d+\s+R$/.exec(raw?.trim() ?? "");
  return m?.[1] ? Number.parseInt(m[1], 10) : null;
};

const getDictValue = (dict: string, key: string): string | undefined => {
  const e = scanPdfDictEntries(dict).find((entry) => entry.decodedKey === key);
  return e ? dict.slice(e.valueStart, e.valueEnd).trim() : undefined;
};

const resolveDictText = (raw: string | undefined, objMap: ReadonlyMap<number, string>): string => {
  if (!raw) return "";
  const ref = parseRefNum(raw);
  return ref !== null ? (objMap.get(ref) ?? "") : raw;
};

function mergeResSubDict(
  baseVal: string | undefined,
  ownVal: string | undefined,
  objMap: ReadonlyMap<number, string>,
): string | undefined {
  if (!ownVal) return baseVal;
  if (!baseVal) return ownVal;
  const baseDict = resolveDictText(baseVal, objMap);
  const ownDict = resolveDictText(ownVal, objMap);
  if (!baseDict.startsWith("<<") || !ownDict.startsWith("<<")) return ownVal;
  const entries = new Map<string, string>();
  for (const d of [baseDict, ownDict]) {
    for (const e of scanPdfDictEntries(d)) {
      entries.set(e.decodedKey, d.slice(e.valueStart, e.valueEnd).trim());
    }
  }
  return `<< ${[...entries.entries()].map(([k, v]) => `${k} ${v}`).join(" ")} >>`;
}

function filterSubResourceDict(
  rawVal: string | undefined,
  usedIds: ReadonlySet<number>,
  objMap: Map<number, string>,
  rawObjMap: Map<number, Uint8Array>,
  allocObjNum: () => number,
): { value: string | null; changed: boolean } {
  const dict = resolveDictText(rawVal, objMap);
  if (!dict.startsWith("<<")) return { value: rawVal ?? null, changed: false };
  const all = scanPdfDictEntries(dict);
  const kept = all.filter((e) => {
    const ref = parseRefNum(dict.slice(e.valueStart, e.valueEnd));
    return ref === null || usedIds.has(ref);
  });
  if (kept.length === all.length) return { value: rawVal ?? null, changed: false };
  if (kept.length === 0) return { value: null, changed: true };
  const nextSub = `<< ${kept.map((e) => `${e.decodedKey} ${dict.slice(e.valueStart, e.valueEnd).trim()}`).join(" ")} >>`;
  const id = allocObjNum();
  objMap.set(id, nextSub);
  rawObjMap.set(id, encodeRawLatin1(nextSub));
  return { value: `${id} 0 R`, changed: true };
}

function collectMergedResEntries(
  srcList: readonly string[],
  objMap: ReadonlyMap<number, string>,
): Map<string, string> {
  const entries = new Map<string, string>();
  for (const d of srcList) {
    if (!d.startsWith("<<")) continue;
    for (const e of scanPdfDictEntries(d)) {
      const val = d.slice(e.valueStart, e.valueEnd).trim();
      const prev = entries.get(e.decodedKey);
      entries.set(e.decodedKey, prev ? (mergeResSubDict(prev, val, objMap) ?? val) : val);
    }
  }
  return entries;
}

function applyEntryFilters(
  entries: Map<string, string>,
  usedXObjects: ReadonlySet<number>,
  usedProperties: ReadonlySet<number>,
  objMap: Map<number, string>,
  rawObjMap: Map<number, Uint8Array>,
  allocObjNum: () => number,
): boolean {
  let changed = false;
  const targets: ReadonlyArray<readonly [string, ReadonlySet<number>]> = [
    ["/XObject", usedXObjects],
    ["/Properties", usedProperties],
  ];
  for (const [key, set] of targets) {
    const cur = entries.get(key);
    if (!cur) continue;
    const res = filterSubResourceDict(cur, set, objMap, rawObjMap, allocObjNum);
    if (!res.changed) continue;
    changed = true;
    if (res.value === null) entries.delete(key);
    else entries.set(key, res.value);
  }
  return changed;
}

/**
 * Materializes inherited `/Resources` onto a `/Page` (when requested) and prunes dead
 * `/XObject` and `/Properties` references using new indirect objects so shared dicts stay intact.
 */
export function materializeAndFilterResources(
  hostDict: string,
  inheritedResRaw: string | undefined,
  materialize: boolean,
  filter: boolean,
  usedXObjects: ReadonlySet<number>,
  usedProperties: ReadonlySet<number>,
  objMap: Map<number, string>,
  rawObjMap: Map<number, Uint8Array>,
  allocObjNum: () => number,
): { dict: string; changed: boolean } {
  const ownResRaw = getDictValue(hostDict, "/Resources");
  const baseResDict = resolveDictText(inheritedResRaw, objMap);
  const ownResDict = resolveDictText(ownResRaw, objMap);
  if (!ownResDict && !(materialize && baseResDict)) return { dict: hostDict, changed: false };
  const entries = collectMergedResEntries(
    materialize ? [baseResDict, ownResDict] : [ownResDict],
    objMap,
  );
  const didMaterialize = materialize && (!ownResRaw || Boolean(baseResDict));
  const didFilter = filter
    ? applyEntryFilters(entries, usedXObjects, usedProperties, objMap, rawObjMap, allocObjNum)
    : false;
  if (!didMaterialize && !didFilter) return { dict: hostDict, changed: false };
  const nextRes = `<< ${[...entries.entries()].map(([k, v]) => `${k} ${v}`).join(" ")} >>`;
  const newResId = allocObjNum();
  objMap.set(newResId, nextRes);
  rawObjMap.set(newResId, encodeRawLatin1(nextRes));
  return {
    dict: stripBalancedPdfDictEntry(hostDict, "/Resources").text.replace(
      />>\s*$/,
      ` /Resources ${newResId} 0 R >>`,
    ),
    changed: true,
  };
}

export interface PageScanRecord {
  objNum: number;
  dictBody: string;
  inheritedResources?: string;
  fonts: Set<number>;
  xObjects: Set<number>;
  properties: Set<number>;
  retainResources: boolean;
}

function pruneFormResources(
  visitedForms: ReadonlySet<number>,
  allUsedXObjects: ReadonlySet<number>,
  allUsedProperties: ReadonlySet<number>,
  objMap: Map<number, string>,
  rawObjMap: Map<number, Uint8Array>,
  allocObjNum: () => number,
): void {
  for (const xoId of visitedForms) {
    const xoDict = objMap.get(xoId);
    if (!xoDict || getDictValue(xoDict, "/Resources") === undefined) continue;
    const next = materializeAndFilterResources(
      xoDict,
      undefined,
      false,
      true,
      allUsedXObjects,
      allUsedProperties,
      objMap,
      rawObjMap,
      allocObjNum,
    );
    if (next.changed) {
      objMap.set(xoId, next.dict);
      rawObjMap.set(xoId, encodeRawLatin1(next.dict));
    }
  }
}

function stripPagesNodeResources(
  objMap: Map<number, string>,
  rawObjMap: Map<number, Uint8Array>,
): void {
  for (const [id, dict] of objMap.entries()) {
    if (!/\/Type\s*\/Pages\b/.test(dict) || getDictValue(dict, "/Resources") === undefined) {
      continue;
    }
    const stripped = stripBalancedPdfDictEntry(dict, "/Resources").text;
    objMap.set(id, stripped);
    rawObjMap.set(id, encodeRawLatin1(stripped));
  }
}

export function applyResourcePruning(
  records: readonly PageScanRecord[],
  visitedForms: ReadonlySet<number>,
  allUsedXObjects: ReadonlySet<number>,
  allUsedProperties: ReadonlySet<number>,
  anyRetainResources: boolean,
  objMap: Map<number, string>,
  rawObjMap: Map<number, Uint8Array>,
  allocObjNum: () => number,
): { hadPagesResources: boolean; updatedPages: Set<number> } {
  const hadPagesResources = [...objMap.values()].some(
    (d) => /\/Type\s*\/Pages\b/.test(d) && getDictValue(d, "/Resources") !== undefined,
  );
  const updatedPages = new Set<number>();
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    const next = materializeAndFilterResources(
      rec.dictBody,
      rec.inheritedResources,
      hadPagesResources,
      !rec.retainResources,
      rec.xObjects,
      rec.properties,
      objMap,
      rawObjMap,
      allocObjNum,
    );
    if (next.changed) {
      objMap.set(rec.objNum, next.dict);
      rawObjMap.set(rec.objNum, encodeRawLatin1(next.dict));
      updatedPages.add(i);
    }
  }
  if (!anyRetainResources) {
    pruneFormResources(
      visitedForms,
      allUsedXObjects,
      allUsedProperties,
      objMap,
      rawObjMap,
      allocObjNum,
    );
  }
  if (hadPagesResources) {
    stripPagesNodeResources(objMap, rawObjMap);
    for (let i = 0; i < records.length; i++) updatedPages.add(i);
  }
  return { hadPagesResources, updatedPages };
}

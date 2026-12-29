import { concatBytes } from "../pdf-crypto.js";
import { scanPdfDictEntries, stripBalancedPdfDictEntry } from "../pdf-dict-strip.js";
import { zlibDeflateSync } from "../pdf-flate.js";
import { splitObjectStream } from "../pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../pdf-raw-latin1.js";
import { resolveOrderedPages } from "../searchable-pdf-writer.js";
import {
  buildPrunedCMap,
  expandCMapEntries,
  resolvePageStreamBytes,
} from "./pdf-type3-classic-rebuild.js";
import {
  extractGlyphCodes,
  parseFontMetrics,
  type ResolvedResources,
  resolveEffectiveResources,
} from "./pdf-type3-font-metrics.js";
import {
  applyResourcePruning,
  filterEncodingDifferences,
  type PageScanRecord,
  writeDictOrInline,
} from "./pdf-type3-resource-prune.js";
import {
  decodeContentStreamBytes,
  decodePdfName,
  type StreamToken,
  tokenizeContentStream,
} from "./pdf-type3-stream-tokenizer.js";

export { resolvePageStreamBytes };

const parseRefNum = (raw: string | undefined): number | null => {
  const m = /^(\d+)\s+\d+\s+R$/.exec(raw?.trim() ?? "");
  return m?.[1] ? Number.parseInt(m[1], 10) : null;
};

const getDictValue = (dict: string, key: string): string | undefined => {
  const e = scanPdfDictEntries(dict).find((entry) => entry.decodedKey === key);
  return e ? dict.slice(e.valueStart, e.valueEnd).trim() : undefined;
};

interface CodeScanState {
  objMap: ReadonlyMap<number, string>;
  rawObjMap: ReadonlyMap<number, Uint8Array>;
  usedByFont: Map<number, Set<number>>;
  retainAll: Set<number>;
  visitedForms: Set<number>;
  pageFonts: Set<number>;
  pageXObjects: Set<number>;
  pageProperties: Set<number>;
  allUsedXObjects: Set<number>;
  allUsedProperties: Set<number>;
  pageRetainResources: boolean;
}

function addFontCodes(
  state: CodeScanState,
  fontId: number | undefined,
  codeBytes: 1 | 2,
  bytes: Uint8Array,
): void {
  if (fontId === undefined) return;
  let set = state.usedByFont.get(fontId);
  if (!set) {
    set = new Set();
    state.usedByFont.set(fontId, set);
  }
  for (const c of extractGlyphCodes(bytes, codeBytes)) set.add(c);
}

function recordOperandBytes(
  state: CodeScanState,
  op: string,
  ops: readonly StreamToken[],
  fontId: number | undefined,
  codeBytes: 1 | 2,
): void {
  const arg = ops.at(-1);
  if (!arg) return;
  if (op === "TJ" && arg.kind === "array") {
    for (const it of arg.items) {
      if (it.kind === "literal" || it.kind === "hex")
        addFontCodes(state, fontId, codeBytes, it.bytes);
    }
    return;
  }
  if (arg.kind === "literal" || arg.kind === "hex")
    addFontCodes(state, fontId, codeBytes, arg.bytes);
}

function markRetainAllResources(res: ResolvedResources, state: CodeScanState): void {
  state.pageRetainResources = true;
  for (const f of res.fonts.values()) state.retainAll.add(f);
  for (const xo of res.xObjects.values()) state.allUsedXObjects.add(xo);
  for (const pr of res.properties.values()) state.allUsedProperties.add(pr);
}

function collectFormCodes(
  xoNum: number,
  res: ResolvedResources,
  state: CodeScanState,
  depth: number,
): void {
  if (state.visitedForms.has(xoNum)) return;
  const xoDict = state.objMap.get(xoNum) ?? "";
  if (!/\/Subtype\s*\/Form\b/.test(xoDict)) return;
  state.visitedForms.add(xoNum);
  const xoRaw = state.rawObjMap.get(xoNum);
  const sp = xoRaw ? splitObjectStream(xoRaw) : null;
  const dec =
    xoRaw && sp ? decodeContentStreamBytes(xoRaw.subarray(sp.dataStart, sp.dataEnd), xoDict) : null;
  const formRes = resolveEffectiveResources(xoDict, state.objMap, res);
  if (dec) collectUsedCodes(dec, formRes, state, depth + 1);
  else markRetainAllResources(formRes, state);
}

function collectNameRefOp(
  op: string,
  ops: readonly StreamToken[],
  res: ResolvedResources,
  state: CodeScanState,
  depth: number,
): void {
  const nt = ops.at(-1);
  const name = nt?.kind === "name" ? decodePdfName(nt.raw) : undefined;
  if (!name) return;
  if (op === "Do") {
    const xoNum = res.xObjects.get(name);
    if (xoNum === undefined) return;
    state.pageXObjects.add(xoNum);
    state.allUsedXObjects.add(xoNum);
    collectFormCodes(xoNum, res, state, depth);
    return;
  }
  const pNum = res.properties.get(name);
  if (pNum !== undefined) {
    state.pageProperties.add(pNum);
    state.allUsedProperties.add(pNum);
  }
}

function collectOpCodes(
  op: string,
  ops: readonly StreamToken[],
  res: ResolvedResources,
  state: CodeScanState,
  depth: number,
  cursor: { activeFont: number | undefined; codeBytes: 1 | 2 },
): void {
  if (op === "Tf" && ops.length >= 2) {
    const nt = ops[ops.length - 2];
    cursor.activeFont = nt?.kind === "name" ? res.fonts.get(decodePdfName(nt.raw)) : undefined;
    cursor.codeBytes =
      cursor.activeFont !== undefined
        ? (parseFontMetrics(cursor.activeFont, state.objMap, state.rawObjMap)?.codeBytes ?? 1)
        : 1;
    return;
  }
  if (op === "Tj" || op === "TJ" || op === "'" || op === '"') {
    recordOperandBytes(state, op, ops, cursor.activeFont, cursor.codeBytes);
    return;
  }
  if (op === "Do" || op === "BDC" || op === "DP") {
    collectNameRefOp(op, ops, res, state, depth);
  }
}

function collectUsedCodes(
  bytes: Uint8Array,
  res: ResolvedResources,
  state: CodeScanState,
  depth = 0,
): void {
  for (const f of res.fonts.values()) state.pageFonts.add(f);
  const tokens = depth <= 32 ? tokenizeContentStream(bytes) : null;
  if (!tokens) {
    markRetainAllResources(res, state);
    return;
  }
  const cursor: { activeFont: number | undefined; codeBytes: 1 | 2 } = {
    activeFont: undefined,
    codeBytes: 1,
  };
  const ops: StreamToken[] = [];
  for (const tok of tokens) {
    if (tok.kind === "inline-image") ops.length = 0;
    else if (tok.kind !== "op") ops.push(tok);
    else {
      collectOpCodes(tok.raw, ops, res, state, depth, cursor);
      ops.length = 0;
    }
  }
}

function pruneType3CharProcsAndEncoding(
  fontDict: string,
  usedCodes: ReadonlySet<number>,
  objMap: Map<number, string>,
  rawObjMap: Map<number, Uint8Array>,
): string {
  const encRaw = getDictValue(fontDict, "/Encoding");
  const encRef = parseRefNum(encRaw);
  const encDict = encRef !== null ? (objMap.get(encRef) ?? "") : (encRaw ?? "");
  const diffsRaw = getDictValue(encDict, "/Differences") ?? "";
  if (!diffsRaw.startsWith("[")) return fontDict;
  const { keepNames, keptDiffs } = filterEncodingDifferences(diffsRaw, usedCodes);
  const newEnc = stripBalancedPdfDictEntry(encDict, "/Differences").text.replace(
    />>\s*$/,
    ` /Differences [${keptDiffs.join(" ")}] >>`,
  );
  const nextFont = writeDictOrInline(fontDict, "/Encoding", encRef, newEnc, objMap, rawObjMap);
  const cpRaw = getDictValue(nextFont, "/CharProcs");
  const cpRef = parseRefNum(cpRaw);
  const cpDict = cpRef !== null ? (objMap.get(cpRef) ?? "") : (cpRaw ?? "");
  if (!cpDict.startsWith("<<")) return nextFont;
  const keptCp = scanPdfDictEntries(cpDict)
    .filter((e) => keepNames.has(decodePdfName(e.decodedKey.slice(1))))
    .map((e) => `/${e.decodedKey.slice(1)} ${cpDict.slice(e.valueStart, e.valueEnd).trim()}`);
  return writeDictOrInline(
    nextFont,
    "/CharProcs",
    cpRef,
    `<< ${keptCp.join(" ")} >>`,
    objMap,
    rawObjMap,
  );
}

function pruneToUnicodeEntry(
  fontDict: string,
  used: ReadonlySet<number>,
  objMap: Map<number, string>,
  rawObjMap: Map<number, Uint8Array>,
  allocObjNum: () => number,
): string {
  const tuRef = parseRefNum(getDictValue(fontDict, "/ToUnicode"));
  if (tuRef === null) return fontDict;
  const tuRaw = rawObjMap.get(tuRef);
  const sp = tuRaw ? splitObjectStream(tuRaw) : null;
  const dec =
    tuRaw && sp
      ? decodeContentStreamBytes(
          tuRaw.subarray(sp.dataStart, sp.dataEnd),
          decodeRawLatin1(tuRaw.subarray(0, sp.dictEnd)),
        )
      : null;
  if (!dec) return fontDict;
  const codeBytes: 1 | 2 = /\/Subtype\s*\/Type0\b/.test(fontDict) ? 2 : 1;
  const entries = expandCMapEntries(decodeRawLatin1(dec)).filter((e) => used.has(e.code));
  if (entries.length === 0) return stripBalancedPdfDictEntry(fontDict, "/ToUnicode").text;
  const comp = zlibDeflateSync(encodeRawLatin1(buildPrunedCMap(entries, codeBytes)));
  const newId = allocObjNum();
  const h = encodeRawLatin1(`<< /Filter /FlateDecode /Length ${comp.byteLength} >>\nstream\n`);
  rawObjMap.set(newId, concatBytes([h, comp, encodeRawLatin1("\nendstream")]));
  objMap.set(newId, decodeRawLatin1(h.subarray(0, h.length - 8)));
  return stripBalancedPdfDictEntry(fontDict, "/ToUnicode").text.replace(
    />>\s*$/,
    ` /ToUnicode ${newId} 0 R >>`,
  );
}

function scanPageFontUsage(
  rootObjNum: number,
  objMap: ReadonlyMap<number, string>,
  rawObjMap: ReadonlyMap<number, Uint8Array>,
): { state: CodeScanState; records: PageScanRecord[]; anyRetainResources: boolean } {
  const state: CodeScanState = {
    objMap,
    rawObjMap,
    usedByFont: new Map(),
    retainAll: new Set(),
    visitedForms: new Set(),
    pageFonts: new Set(),
    pageXObjects: new Set(),
    pageProperties: new Set(),
    allUsedXObjects: new Set(),
    allUsedProperties: new Set(),
    pageRetainResources: false,
  };
  const records: PageScanRecord[] = [];
  let anyRetainResources = false;
  for (const page of resolveOrderedPages(rootObjNum, objMap)) {
    state.pageFonts = new Set();
    state.pageXObjects = new Set();
    state.pageProperties = new Set();
    state.pageRetainResources = false;
    const inherited = page.inheritedResources
      ? resolveEffectiveResources(`<< /Resources ${page.inheritedResources} >>`, objMap)
      : undefined;
    const res = resolveEffectiveResources(page.dictBody, objMap, inherited);
    const bytes = resolvePageStreamBytes(page.dictBody, objMap, rawObjMap);
    if (bytes) collectUsedCodes(bytes, res, state);
    else {
      markRetainAllResources(res, state);
      for (const f of res.fonts.values()) state.pageFonts.add(f);
    }
    if (state.pageRetainResources) anyRetainResources = true;
    records.push({
      objNum: page.objNum,
      dictBody: page.dictBody,
      inheritedResources: page.inheritedResources,
      fonts: state.pageFonts,
      xObjects: state.pageXObjects,
      properties: state.pageProperties,
      retainResources: state.pageRetainResources,
    });
  }
  return { state, records, anyRetainResources };
}

function pruneSingleTargetFont(
  fontId: number,
  state: CodeScanState,
  objMap: Map<number, string>,
  rawObjMap: Map<number, Uint8Array>,
  allocObjNum: () => number,
): boolean {
  const dict = state.retainAll.has(fontId) ? undefined : objMap.get(fontId);
  if (!dict) return false;
  const used = state.usedByFont.get(fontId) ?? new Set<number>();
  let nextDict = pruneToUnicodeEntry(dict, used, objMap, rawObjMap, allocObjNum);
  if (/\/Subtype\s*\/Type3\b/.test(nextDict)) {
    nextDict = pruneType3CharProcsAndEncoding(nextDict, used, objMap, rawObjMap);
  }
  if (nextDict !== dict) {
    objMap.set(fontId, nextDict);
    rawObjMap.set(fontId, encodeRawLatin1(nextDict));
  }
  return true;
}

export interface FontPruneResult {
  changed: boolean;
  affectedPages: number[];
  hadPagesResources: boolean;
}

/** Scans surviving pages/Forms and prunes unused `/ToUnicode`, Type 3 `/CharProcs`, `/XObject`, and `/Properties` (#3946). */
export function pruneFontSideChannels(
  rootObjNum: number,
  targetFonts: ReadonlySet<number>,
  objMap: Map<number, string>,
  rawObjMap: Map<number, Uint8Array>,
  allocObjNum: () => number,
): FontPruneResult {
  if (targetFonts.size === 0)
    return { changed: false, affectedPages: [], hadPagesResources: false };
  const { state, records, anyRetainResources } = scanPageFontUsage(rootObjNum, objMap, rawObjMap);
  const { hadPagesResources, updatedPages } = applyResourcePruning(
    records,
    state.visitedForms,
    state.allUsedXObjects,
    state.allUsedProperties,
    anyRetainResources,
    objMap,
    rawObjMap,
    allocObjNum,
  );
  const prunedFonts = new Set<number>();
  for (const fontId of targetFonts) {
    if (pruneSingleTargetFont(fontId, state, objMap, rawObjMap, allocObjNum))
      prunedFonts.add(fontId);
  }
  const affected = new Set(updatedPages);
  for (let i = 0; i < records.length; i++) {
    if ([...prunedFonts].some((f) => records[i]?.fonts.has(f))) affected.add(i);
  }
  return {
    changed: prunedFonts.size > 0 || updatedPages.size > 0 || hadPagesResources,
    affectedPages: [...affected].sort((a, b) => a - b),
    hadPagesResources,
  };
}

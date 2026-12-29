import { VellumError } from "../errors.js";
import { readPdfForRewrite } from "../pdf-classic-xref.js";
import { concatBytes } from "../pdf-crypto.js";
import { scanPdfDictEntries, stripBalancedPdfDictEntry } from "../pdf-dict-strip.js";
import { zlibDeflateSync } from "../pdf-flate.js";
import { splitObjectStream } from "../pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../pdf-raw-latin1.js";
import { resolveOrderedPages } from "../searchable-pdf-writer.js";
import {
  markDocNeedsPagesResourceScrub,
  rebuildReachableClassicPdf,
} from "./pdf-type3-classic-rebuild.js";
import { pruneFontSideChannels, resolvePageStreamBytes } from "./pdf-type3-cmap-prune.js";
import { type FontMetrics, resolveEffectiveResources } from "./pdf-type3-font-metrics.js";
import { type Type3BatchVerifyTarget, verifyAndImportType3Batch } from "./pdf-type3-page-verify.js";
import { redactContentStream, type StreamRewriteContext } from "./pdf-type3-stream-redactor.js";
import { canRedactType3BatchViaRustWasm, runRustWasmType3Batch } from "./pdf-type3-wasm-bridge.js";
import type { PdfBox } from "./pdfium-redaction.js";
import { IDENTITY_MATRIX } from "./pdfium-redaction-geometry.js";
import type { SavedPageRedactionExpectation } from "./pdfium-redaction-verify.js";
import type { PdfiumModule, VellumCoreModule } from "./pdfium-types.js";

function parseRefNum(raw: string | undefined): number | null {
  const m = /^(\d+)\s+\d+\s+R$/.exec(raw?.trim() ?? "");
  return m?.[1] ? Number.parseInt(m[1], 10) : null;
}

function getDictValue(dict: string, key: string): string | undefined {
  const e = scanPdfDictEntries(dict).find((entry) => entry.decodedKey === key);
  return e ? dict.slice(e.valueStart, e.valueEnd).trim() : undefined;
}

function patchPageResources(
  pageDict: string,
  inheritedResRaw: string | undefined,
  extraXObjects: Map<string, number>,
  extraProps: Map<string, number>,
  objMap: Map<number, string>,
  rawObjMap: Map<number, Uint8Array>,
  allocObjNum: () => number,
): string {
  if (extraXObjects.size === 0 && extraProps.size === 0) return pageDict;
  const baseRaw = getDictValue(pageDict, "/Resources") ?? inheritedResRaw ?? "<< >>";
  const baseRef = parseRefNum(baseRaw);
  let resDict = baseRef !== null ? (objMap.get(baseRef) ?? "<< >>") : baseRaw;
  const patchSub = (key: "/XObject" | "/Properties", extras: Map<string, number>) => {
    if (extras.size === 0) return;
    const subRaw = getDictValue(resDict, key);
    const subRef = parseRefNum(subRaw);
    const baseSub = subRef !== null ? (objMap.get(subRef) ?? "<< >>") : (subRaw ?? "<< >>");
    const additions = [...extras.entries()].map(([k, v]) => `/${k} ${v} 0 R`).join(" ");
    const nextSub = baseSub.replace(/>>\s*$/, ` ${additions} >>`);
    const subId = allocObjNum();
    objMap.set(subId, nextSub);
    rawObjMap.set(subId, encodeRawLatin1(nextSub));
    resDict = stripBalancedPdfDictEntry(resDict, key).text.replace(
      />>\s*$/,
      ` ${key} ${subId} 0 R >>`,
    );
  };
  patchSub("/XObject", extraXObjects);
  patchSub("/Properties", extraProps);
  const newResId = allocObjNum();
  objMap.set(newResId, resDict);
  rawObjMap.set(newResId, encodeRawLatin1(resDict));
  return stripBalancedPdfDictEntry(pageDict, "/Resources").text.replace(
    />>\s*$/,
    ` /Resources ${newResId} 0 R >>`,
  );
}

function buildMaskOverlayCommands(boxes: readonly PdfBox[]): Uint8Array {
  const cmds = boxes.map((b) => {
    const w = Math.max(1, b.right - b.left);
    const h = Math.max(1, b.top - b.bottom);
    return `q 0 0 0 rg ${b.left.toFixed(4)} ${b.bottom.toFixed(4)} ${w.toFixed(4)} ${h.toFixed(4)} re f Q`;
  });
  return encodeRawLatin1(`\nQ\n${cmds.join("\n")}\n`);
}

function buildObjectMaps(sourceBytes: Uint8Array): {
  rootObjNum: number;
  infoObjNum: number;
  objMap: Map<number, string>;
  rawObjMap: Map<number, Uint8Array>;
  nextObjNum: number;
} | null {
  const source = readPdfForRewrite(sourceBytes);
  if (source.fields.has("Encrypt")) return null;
  const rootObjNum = Number.parseInt(source.fields.get("Root") ?? "0", 10);
  const infoObjNum = Number.parseInt(source.fields.get("Info") ?? "0", 10) || 0;
  if (!rootObjNum) return null;
  const objMap = new Map<number, string>();
  const rawObjMap = new Map<number, Uint8Array>();
  let nextObjNum = Number(source.fields.get("Size")) || 1;
  for (const o of source.objects) {
    nextObjNum = Math.max(nextObjNum, o.objectNumber + 1);
    rawObjMap.set(o.objectNumber, o.bodyBytes);
    const sp = splitObjectStream(o.bodyBytes);
    objMap.set(
      o.objectNumber,
      decodeRawLatin1(sp ? o.bodyBytes.subarray(0, sp.dictEnd) : o.bodyBytes),
    );
  }
  return { rootObjNum, infoObjNum, objMap, rawObjMap, nextObjNum };
}

export interface Type3BatchPageInput {
  pageIndex: number;
  boxes: readonly PdfBox[];
  expectation: SavedPageRedactionExpectation;
  pageTokens: readonly string[];
}

export interface Type3BatchStreamRedactResult {
  succeeded: Map<number, { removedCount: number; adjustedPreOutsideChars: number }>;
  fallbackTargets: Type3BatchPageInput[];
}

export interface Type3StreamRedactResult {
  ok: boolean;
  bytes?: Uint8Array;
  removedCount: number;
  adjustedPreOutsideChars?: number;
}

function stageSingleBatchPage(
  target: Type3BatchPageInput,
  orderedPages: ReturnType<typeof resolveOrderedPages>,
  objMap: Map<number, string>,
  rawObjMap: Map<number, Uint8Array>,
  nextObjNumRef: { value: number },
  fontCache: Map<number, FontMetrics | null>,
  allTouchedFonts: Set<number>,
): Type3BatchVerifyTarget | null {
  const pageMeta = orderedPages[target.pageIndex];
  const contentBytes = pageMeta
    ? resolvePageStreamBytes(pageMeta.dictBody, objMap, rawObjMap)
    : null;
  if (!pageMeta || !contentBytes) return null;

  const stagedObj = new Map(objMap);
  const stagedRaw = new Map(rawObjMap);
  let stagedNext = nextObjNumRef.value;
  const alloc = () => stagedNext++;
  const inherited = pageMeta.inheritedResources
    ? resolveEffectiveResources(`<< /Resources ${pageMeta.inheritedResources} >>`, stagedObj)
    : undefined;
  const resources = resolveEffectiveResources(pageMeta.dictBody, stagedObj, inherited);
  const ctx: StreamRewriteContext = {
    objMap: stagedObj,
    rawObjMap: stagedRaw,
    allocObjNum: alloc,
    boxes: target.boxes,
    redactedTokens: target.pageTokens,
    fontCache,
    touchedFonts: new Set(),
    removedCount: 0,
    droppedTextCount: 0,
    droppedInFormCount: 0,
    modified: false,
  };
  const rewritten = redactContentStream(contentBytes, resources, IDENTITY_MATRIX, ctx);
  if (!rewritten) return null;

  const wrapped = concatBytes([
    encodeRawLatin1("q\n"),
    rewritten.bytes,
    buildMaskOverlayCommands(target.boxes),
  ]);
  const comp = zlibDeflateSync(wrapped);
  const newContentId = alloc();
  const head = encodeRawLatin1(`<< /Filter /FlateDecode /Length ${comp.byteLength} >>\nstream\n`);
  stagedRaw.set(newContentId, concatBytes([head, comp, encodeRawLatin1("\nendstream")]));
  stagedObj.set(newContentId, decodeRawLatin1(head.subarray(0, head.length - 8)));

  let nextPageDict = stripBalancedPdfDictEntry(pageMeta.dictBody, "/Contents").text.replace(
    />>\s*$/,
    ` /Contents ${newContentId} 0 R >>`,
  );
  nextPageDict = patchPageResources(
    nextPageDict,
    pageMeta.inheritedResources,
    rewritten.extraXObjects,
    rewritten.extraProperties,
    stagedObj,
    stagedRaw,
    alloc,
  );
  stagedObj.set(pageMeta.objNum, nextPageDict);
  stagedRaw.set(pageMeta.objNum, encodeRawLatin1(nextPageDict));

  for (const [k, v] of stagedObj) objMap.set(k, v);
  for (const [k, v] of stagedRaw) rawObjMap.set(k, v);
  nextObjNumRef.value = stagedNext;
  for (const f of ctx.touchedFonts) allTouchedFonts.add(f);
  return {
    pageIndex: target.pageIndex,
    boxes: target.boxes,
    expectation: target.expectation,
    pageTokens: target.pageTokens,
    removedCount: ctx.removedCount,
    droppedTextCount: ctx.droppedTextCount,
    droppedInFormCount: ctx.droppedInFormCount,
  };
}

function collectRefIdsFromRaw(raw: string, out: Set<number>): void {
  for (const m of raw.matchAll(/(\d+)\s+\d+\s+R\b/g)) out.add(Number.parseInt(m[1], 10));
}

function collectFallbackContentObjNums(
  fallbackTargets: readonly Type3BatchPageInput[],
  orderedPages: ReturnType<typeof resolveOrderedPages>,
  objMap: ReadonlyMap<number, string>,
): Set<number> {
  const out = new Set<number>();
  for (const t of fallbackTargets) {
    const dict = orderedPages[t.pageIndex]?.dictBody;
    const raw = dict ? getDictValue(dict, "/Contents") : undefined;
    if (!raw) continue;
    if (raw.startsWith("[")) {
      collectRefIdsFromRaw(raw, out);
      continue;
    }
    const id = parseRefNum(raw);
    if (id === null) continue;
    const target = objMap.get(id) ?? "";
    if (target.trim().startsWith("[")) collectRefIdsFromRaw(target, out);
    else out.add(id);
  }
  return out;
}

/**
 * Redacts multiple Type 3 font pages in a single PDF parse, font/resource prune,
 * classic-xref rebuild, PDFium verification, `verifyRedactionIntegrity`, and import pass.
 * Unsupported pages fail closed individually into `fallbackTargets` (#3955, #3956).
 */
export function tryRedactType3PagesBatchViaStream(
  pdfium: PdfiumModule,
  docHandle: number,
  sourceBytes: Uint8Array,
  targets: readonly Type3BatchPageInput[],
  password?: string,
  beforeCommit?: () => void,
  core?: VellumCoreModule,
  preserveMetadata = false,
  reloadDocBytes?: (bytes: Uint8Array) => number,
): Type3BatchStreamRedactResult {
  if (targets.length === 0) return { succeeded: new Map(), fallbackTargets: [] };
  if (core && canRedactType3BatchViaRustWasm(core)) {
    const wasmRes = runRustWasmType3Batch(
      pdfium,
      docHandle,
      sourceBytes,
      targets,
      core,
      password,
      beforeCommit,
      preserveMetadata,
      reloadDocBytes,
    );
    if (wasmRes) return wasmRes;
  }
  try {
    const maps = buildObjectMaps(sourceBytes);
    if (!maps) return { succeeded: new Map(), fallbackTargets: [...targets] };
    const { rootObjNum, infoObjNum, objMap, rawObjMap } = maps;
    const nextObjNumRef = { value: maps.nextObjNum };
    const allocObjNum = () => nextObjNumRef.value++;
    const orderedPages = resolveOrderedPages(rootObjNum, objMap);
    const fontCache = new Map<number, FontMetrics | null>();
    const allTouchedFonts = new Set<number>();
    const stagedSucceeded: Type3BatchVerifyTarget[] = [];
    const fallbackTargets: Type3BatchPageInput[] = [];
    for (const target of targets) {
      const hit = stageSingleBatchPage(
        target,
        orderedPages,
        objMap,
        rawObjMap,
        nextObjNumRef,
        fontCache,
        allTouchedFonts,
      );
      if (hit) stagedSucceeded.push(hit);
      else fallbackTargets.push(target);
    }
    if (stagedSucceeded.length === 0) {
      return { succeeded: new Map(), fallbackTargets };
    }
    const pruneRes = pruneFontSideChannels(
      rootObjNum,
      allTouchedFonts,
      objMap,
      rawObjMap,
      allocObjNum,
    );
    const candidateBytes = rebuildReachableClassicPdf(rawObjMap, rootObjNum, infoObjNum);
    const fallbackStreamIds = collectFallbackContentObjNums(fallbackTargets, orderedPages, objMap);
    const verified = verifyAndImportType3Batch(
      pdfium,
      docHandle,
      sourceBytes,
      candidateBytes,
      stagedSucceeded,
      pruneRes.affectedPages,
      password,
      beforeCommit,
      fallbackStreamIds,
      undefined,
      preserveMetadata,
      reloadDocBytes,
    );
    if (!verified) return { succeeded: new Map(), fallbackTargets: [...targets] };
    if (!reloadDocBytes && pruneRes.hadPagesResources) {
      markDocNeedsPagesResourceScrub(pdfium, docHandle);
    }
    return { succeeded: verified, fallbackTargets };
  } catch (err) {
    if (err instanceof VellumError && err.details?.nonBodyRedactionFailure === "true") {
      throw err;
    }
    return { succeeded: new Map(), fallbackTargets: [...targets] };
  }
}

/** Single-page convenience wrapper around `tryRedactType3PagesBatchViaStream` (#3946, #3955). */
export function tryRedactType3PageViaStream(
  pdfium: PdfiumModule,
  docHandle: number,
  sourceBytes: Uint8Array,
  pageIndex: number,
  boxes: readonly PdfBox[],
  expectation: SavedPageRedactionExpectation,
  redactedTokens: readonly string[],
  password?: string,
  beforeCommit?: () => void,
  core?: VellumCoreModule,
): Type3StreamRedactResult {
  const res = tryRedactType3PagesBatchViaStream(
    pdfium,
    docHandle,
    sourceBytes,
    [{ pageIndex, boxes, expectation, pageTokens: redactedTokens }],
    password,
    beforeCommit,
    core,
  );
  const hit = res.succeeded.get(pageIndex);
  if (!hit) return { ok: false, removedCount: 0 };
  return {
    ok: true,
    removedCount: hit.removedCount,
    adjustedPreOutsideChars: hit.adjustedPreOutsideChars,
  };
}

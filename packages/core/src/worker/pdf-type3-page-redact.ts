import { readPdfForRewrite } from "../pdf-classic-xref.js";
import { concatBytes } from "../pdf-crypto.js";
import { scanPdfDictEntries, stripBalancedPdfDictEntry } from "../pdf-dict-strip.js";
import { zlibDeflateSync } from "../pdf-flate.js";
import { splitObjectStream } from "../pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../pdf-raw-latin1.js";
import { verifyRedactionIntegrity } from "../redaction-verify.js";
import { resolveOrderedPages } from "../searchable-pdf-writer.js";
import {
  markDocNeedsPagesResourceScrub,
  rebuildReachableClassicPdf,
} from "./pdf-type3-classic-rebuild.js";
import { pruneFontSideChannels, resolvePageStreamBytes } from "./pdf-type3-cmap-prune.js";
import { resolveEffectiveResources } from "./pdf-type3-font-metrics.js";
import { redactContentStream, type StreamRewriteContext } from "./pdf-type3-stream-redactor.js";
import { loadPdfBytesHandle } from "./pdfium-page-ops.js";
import type { PdfBox } from "./pdfium-redaction.js";
import { IDENTITY_MATRIX } from "./pdfium-redaction-geometry.js";
import { isSimpleStructuralPath } from "./pdfium-redaction-path.js";
import { hasNonAscii } from "./pdfium-redaction-side-helpers.js";
import {
  type SavedPageRedactionExpectation,
  verifySavedRedactionBytes,
} from "./pdfium-redaction-verify.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { checkedMalloc } from "./wasm-memory.js";

const FPDF_PAGEOBJ_PATH = 2;
const FPDF_PAGEOBJ_IMAGE = 3;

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

function extractSurvivingPageText(
  pdfium: PdfiumModule,
  bytes: Uint8Array,
  pageIndex: number,
): string {
  const loaded = loadPdfBytesHandle(pdfium, bytes);
  try {
    const page = pdfium._FPDF_LoadPage(loaded.docHandle, pageIndex);
    if (!page) return "";
    try {
      const tp = pdfium._FPDFText_LoadPage(page);
      if (!tp) return "";
      try {
        const count = pdfium._FPDFText_CountChars(tp);
        let out = "";
        for (let i = 0; i < count; i++) {
          const cp = pdfium._FPDFText_GetUnicode(tp, i);
          if (cp > 0) out += String.fromCodePoint(cp);
        }
        return out;
      } finally {
        pdfium._FPDFText_ClosePage(tp);
      }
    } finally {
      pdfium._FPDF_ClosePage(page);
    }
  } finally {
    pdfium._FPDF_CloseDocument(loaded.docHandle);
    pdfium._free(loaded.dataPtr);
  }
}

function checkIntersectingGraphicsObject(
  pdfium: PdfiumModule,
  obj: number,
  bPtr: number,
  boxes: readonly PdfBox[],
): "ok" | "image" | "path" {
  if (!obj || !pdfium._FPDFPageObj_GetBounds(obj, bPtr, bPtr + 4, bPtr + 8, bPtr + 12)) return "ok";
  const bb = bPtr >> 2;
  const box: PdfBox = {
    left: pdfium.HEAPF32[bb] ?? 0,
    bottom: pdfium.HEAPF32[bb + 1] ?? 0,
    right: pdfium.HEAPF32[bb + 2] ?? 0,
    top: pdfium.HEAPF32[bb + 3] ?? 0,
  };
  const hit = boxes.some(
    (m) => box.left < m.right && box.right > m.left && box.bottom < m.top && box.top > m.bottom,
  );
  if (!hit) return "ok";
  const type = pdfium._FPDFPageObj_GetType(obj);
  if (type === FPDF_PAGEOBJ_IMAGE) return "image";
  if (type === FPDF_PAGEOBJ_PATH && !isSimpleStructuralPath(pdfium, obj, box, [...boxes])) {
    return "path";
  }
  return "ok";
}

function verifyNoLeakedIntersectingGraphics(
  pdfium: PdfiumModule,
  bytes: Uint8Array,
  pageIndex: number,
  boxes: readonly PdfBox[],
): boolean {
  const loaded = loadPdfBytesHandle(pdfium, bytes);
  const bPtr = checkedMalloc(pdfium, 16, "type3 gfx check");
  try {
    const page = pdfium._FPDF_LoadPage(loaded.docHandle, pageIndex);
    if (!page) return false;
    try {
      const count = pdfium._FPDFPage_CountObjects(page);
      let hitPaths = 0;
      for (let i = 0; i < count; i++) {
        const res = checkIntersectingGraphicsObject(
          pdfium,
          pdfium._FPDFPage_GetObject(page, i),
          bPtr,
          boxes,
        );
        if (res === "image") return false;
        if (res === "path") hitPaths += 1;
      }
      // Allow up to `boxes.length` opaque mask rectangles inserted by redaction.
      return hitPaths <= boxes.length;
    } finally {
      pdfium._FPDF_ClosePage(page);
    }
  } finally {
    pdfium._free(bPtr);
    pdfium._FPDF_CloseDocument(loaded.docHandle);
    pdfium._free(loaded.dataPtr);
  }
}

export interface Type3StreamRedactResult {
  ok: boolean;
  bytes?: Uint8Array;
  removedCount: number;
  adjustedPreOutsideChars?: number;
}

function buildObjectMaps(sourceBytes: Uint8Array): {
  rootObjNum: number;
  infoObjNum: number;
  objMap: Map<number, string>;
  rawObjMap: Map<number, Uint8Array>;
  allocObjNum: () => number;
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
  return { rootObjNum, infoObjNum, objMap, rawObjMap, allocObjNum: () => nextObjNum++ };
}

function verifyAndImportType3Candidate(
  pdfium: PdfiumModule,
  docHandle: number,
  sourceBytes: Uint8Array,
  candidateBytes: Uint8Array,
  pageIndex: number,
  pagesToImport: readonly number[],
  boxes: readonly PdfBox[],
  expectation: SavedPageRedactionExpectation,
  redactedTokens: readonly string[],
  ctx: StreamRewriteContext,
  password?: string,
  beforeCommit?: () => void,
): number | null {
  // PDFium reports Form-local coordinates for /ActualText inside Form XObjects, which can
  // inflate `preOutsideChars` with glyphs inside masked regions. Reconcile strictly via
  // `preTotalChars - droppedTextCount` only when glyphs were dropped inside a Form XObject.
  let adjustedPreOutsideChars = expectation.preOutsideChars;
  if (ctx.droppedInFormCount > 0) {
    const preText = extractSurvivingPageText(pdfium, sourceBytes, pageIndex).replace(/\s/g, "");
    adjustedPreOutsideChars = Math.min(
      expectation.preOutsideChars,
      Math.max(0, preText.length - ctx.droppedTextCount),
    );
  }
  verifySavedRedactionBytes(
    pdfium,
    candidateBytes,
    [{ ...expectation, preOutsideChars: adjustedPreOutsideChars, strictPreservation: true }],
    { password },
  );
  if (!verifyNoLeakedIntersectingGraphics(pdfium, candidateBytes, pageIndex, boxes)) return null;
  const survivingText = extractSurvivingPageText(pdfium, candidateBytes, pageIndex);
  const exclusiveTerms = redactedTokens
    .map((t) => t.trim())
    .filter((t) => (t.length >= 2 || hasNonAscii(t)) && !survivingText.includes(t));
  if (exclusiveTerms.length > 0) {
    const report = verifyRedactionIntegrity(candidateBytes, exclusiveTerms);
    if (report.leakedTerms.length > 0 || report.uninspectedStreams > 0) return null;
  }
  if (
    typeof pdfium._FPDF_ImportPagesByIndex !== "function" ||
    typeof pdfium._FPDFPage_Delete !== "function"
  ) {
    return null;
  }
  beforeCommit?.();
  const loaded = loadPdfBytesHandle(pdfium, candidateBytes, password);
  const idxPtr = checkedMalloc(pdfium, 4, "type3 import idx");
  try {
    for (const p of pagesToImport) {
      pdfium.HEAP32[idxPtr >> 2] = p;
      if (!pdfium._FPDF_ImportPagesByIndex(docHandle, loaded.docHandle, idxPtr, 1, p)) {
        return null;
      }
      pdfium._FPDFPage_Delete(docHandle, p + 1);
    }
  } finally {
    pdfium._free(idxPtr);
    pdfium._FPDF_CloseDocument(loaded.docHandle);
    pdfium._free(loaded.dataPtr);
  }
  return adjustedPreOutsideChars;
}

/**
 * Attempts lossless content-stream redaction on a Type 3 font page (preserving all unmasked
 * searchable/selectable text, positions, and layout), verifying the saved PDF bytes in both
 * PDFium and `verifyRedactionIntegrity`. Returns `{ ok: false }` on any unsupported structure
 * or verification failure so callers fail closed to rasterization (#3946).
 */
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
): Type3StreamRedactResult {
  try {
    const maps = buildObjectMaps(sourceBytes);
    if (!maps) return { ok: false, removedCount: 0 };
    const { rootObjNum, infoObjNum, objMap, rawObjMap, allocObjNum } = maps;
    const pageMeta = resolveOrderedPages(rootObjNum, objMap)[pageIndex];
    const contentBytes = pageMeta
      ? resolvePageStreamBytes(pageMeta.dictBody, objMap, rawObjMap)
      : null;
    if (!pageMeta || !contentBytes) return { ok: false, removedCount: 0 };

    const inherited = pageMeta.inheritedResources
      ? resolveEffectiveResources(`<< /Resources ${pageMeta.inheritedResources} >>`, objMap)
      : undefined;
    const resources = resolveEffectiveResources(pageMeta.dictBody, objMap, inherited);
    const ctx: StreamRewriteContext = {
      objMap,
      rawObjMap,
      allocObjNum,
      boxes,
      redactedTokens,
      fontCache: new Map(),
      touchedFonts: new Set(),
      removedCount: 0,
      droppedTextCount: 0,
      droppedInFormCount: 0,
      modified: false,
    };
    const rewritten = redactContentStream(contentBytes, resources, IDENTITY_MATRIX, ctx);
    if (!rewritten) return { ok: false, removedCount: 0 };

    const wrapped = concatBytes([
      encodeRawLatin1("q\n"),
      rewritten.bytes,
      buildMaskOverlayCommands(boxes),
    ]);
    const comp = zlibDeflateSync(wrapped);
    const newContentId = allocObjNum();
    const head = encodeRawLatin1(`<< /Filter /FlateDecode /Length ${comp.byteLength} >>\nstream\n`);
    rawObjMap.set(newContentId, concatBytes([head, comp, encodeRawLatin1("\nendstream")]));
    objMap.set(newContentId, decodeRawLatin1(head.subarray(0, head.length - 8)));

    let nextPageDict = stripBalancedPdfDictEntry(pageMeta.dictBody, "/Contents").text.replace(
      />>\s*$/,
      ` /Contents ${newContentId} 0 R >>`,
    );
    nextPageDict = patchPageResources(
      nextPageDict,
      pageMeta.inheritedResources,
      rewritten.extraXObjects,
      rewritten.extraProperties,
      objMap,
      rawObjMap,
      allocObjNum,
    );
    objMap.set(pageMeta.objNum, nextPageDict);
    rawObjMap.set(pageMeta.objNum, encodeRawLatin1(nextPageDict));

    const pruneRes = pruneFontSideChannels(
      rootObjNum,
      ctx.touchedFonts,
      objMap,
      rawObjMap,
      allocObjNum,
    );
    const candidateBytes = rebuildReachableClassicPdf(rawObjMap, rootObjNum, infoObjNum);
    const pagesToImport = [...new Set([pageIndex, ...pruneRes.affectedPages])].sort(
      (a, b) => a - b,
    );
    const adjusted = verifyAndImportType3Candidate(
      pdfium,
      docHandle,
      sourceBytes,
      candidateBytes,
      pageIndex,
      pagesToImport,
      boxes,
      expectation,
      redactedTokens,
      ctx,
      password,
      beforeCommit,
    );
    if (adjusted === null) return { ok: false, removedCount: 0 };
    if (pruneRes.hadPagesResources) markDocNeedsPagesResourceScrub(pdfium, docHandle);
    return {
      ok: true,
      bytes: candidateBytes,
      removedCount: ctx.removedCount,
      adjustedPreOutsideChars: adjusted,
    };
  } catch {
    return { ok: false, removedCount: 0 };
  }
}

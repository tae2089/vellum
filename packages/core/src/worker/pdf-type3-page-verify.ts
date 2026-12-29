import { VellumError } from "../errors.js";
import { parseIndirectObjects } from "../pdf-object-parser.js";
import { verifyRedactionIntegrity } from "../redaction-verify.js";
import { extractPdfVerificationText } from "../redaction-verify-stream.js";
import { scrubAndVerifyPostRedaction } from "./pdf-redact-post-wasm-bridge.js";
import { loadPdfBytesHandle } from "./pdfium-page-ops.js";
import type { PdfBox } from "./pdfium-redaction.js";
import { isSimpleStructuralPath } from "./pdfium-redaction-path.js";
import { hasNonAscii } from "./pdfium-redaction-side-helpers.js";
import { countUnredactedChars } from "./pdfium-redaction-type3.js";
import {
  assertNoTextRemainsInBoxes,
  countUnredactedGraphics,
  type SavedPageRedactionExpectation,
} from "./pdfium-redaction-verify.js";
import type { PdfiumModule, VellumCoreModule } from "./pdfium-types.js";
import { checkedMalloc } from "./wasm-memory.js";

const FPDF_PAGEOBJ_PATH = 2;
const FPDF_PAGEOBJ_IMAGE = 3;

export interface Type3BatchVerifyTarget {
  pageIndex: number;
  boxes: readonly PdfBox[];
  expectation: SavedPageRedactionExpectation;
  pageTokens: readonly string[];
  removedCount: number;
  droppedTextCount: number;
  droppedInFormCount: number;
}

function readPageChars(pdfium: PdfiumModule, docHandle: number, pageIndex: number): string {
  const page = pdfium._FPDF_LoadPage(docHandle, pageIndex);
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
}

function checkIntersectingGraphic(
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

function verifyPageGraphicsAndText(
  pdfium: PdfiumModule,
  candDoc: number,
  target: Type3BatchVerifyTarget,
  adjustedPreChars: number,
  bPtr: number,
): boolean {
  const page = pdfium._FPDF_LoadPage(candDoc, target.pageIndex);
  if (!page) return false;
  try {
    assertNoTextRemainsInBoxes(pdfium, page, [...target.boxes], target.pageIndex, true);
    const postGraphics = countUnredactedGraphics(pdfium, page, [...target.boxes], target.pageIndex);
    if (
      target.expectation.preOutsideGraphics > 0 &&
      postGraphics < target.expectation.preOutsideGraphics
    ) {
      return false;
    }
    const postChars = countUnredactedChars(pdfium, page, [...target.boxes]);
    if (adjustedPreChars > 0 && postChars < adjustedPreChars) return false;
    const count = pdfium._FPDFPage_CountObjects(page);
    let hitPaths = 0;
    for (let i = 0; i < count; i++) {
      const res = checkIntersectingGraphic(
        pdfium,
        pdfium._FPDFPage_GetObject(page, i),
        bPtr,
        target.boxes,
      );
      if (res === "image") return false;
      if (res === "path") hitPaths += 1;
    }
    return hitPaths <= target.boxes.length;
  } finally {
    pdfium._FPDF_ClosePage(page);
  }
}

function computeAdjustedPreChars(
  pdfium: PdfiumModule,
  sourceBytes: Uint8Array,
  targets: readonly Type3BatchVerifyTarget[],
  password?: string,
): Map<number, number> {
  const out = new Map<number, number>();
  const needSource = targets.some((t) => t.droppedInFormCount > 0);
  if (!needSource) {
    for (const t of targets) out.set(t.pageIndex, t.expectation.preOutsideChars);
    return out;
  }
  const srcLoaded = loadPdfBytesHandle(pdfium, sourceBytes, password);
  try {
    for (const t of targets) {
      if (t.droppedInFormCount <= 0) {
        out.set(t.pageIndex, t.expectation.preOutsideChars);
        continue;
      }
      const preText = readPageChars(pdfium, srcLoaded.docHandle, t.pageIndex).replace(/\s/g, "");
      out.set(
        t.pageIndex,
        Math.min(t.expectation.preOutsideChars, Math.max(0, preText.length - t.droppedTextCount)),
      );
    }
    return out;
  } finally {
    pdfium._FPDF_CloseDocument(srcLoaded.docHandle);
    pdfium._free(srcLoaded.dataPtr);
  }
}

function importPagesBatch(
  pdfium: PdfiumModule,
  docHandle: number,
  candDoc: number,
  pagesToImport: readonly number[],
): boolean {
  if (
    typeof pdfium._FPDF_ImportPagesByIndex !== "function" ||
    typeof pdfium._FPDFPage_Delete !== "function"
  ) {
    return false;
  }
  const idxPtr = checkedMalloc(pdfium, 4, "type3 batch import idx");
  try {
    for (const p of pagesToImport) {
      pdfium.HEAP32[idxPtr >> 2] = p;
      if (!pdfium._FPDF_ImportPagesByIndex(docHandle, candDoc, idxPtr, 1, p)) return false;
      pdfium._FPDFPage_Delete(docHandle, p + 1);
    }
    return true;
  } finally {
    pdfium._free(idxPtr);
  }
}

function collectExclusiveTerms(
  pdfium: PdfiumModule,
  candDoc: number,
  targets: readonly Type3BatchVerifyTarget[],
  adjustedMap: ReadonlyMap<number, number>,
  bPtr: number,
): Set<string> | null {
  const pageCount = pdfium._FPDF_GetPageCount(candDoc);
  const exclusiveTerms = new Set<string>();
  for (const t of targets) {
    if (t.pageIndex < 0 || t.pageIndex >= pageCount) return null;
    const adjusted = adjustedMap.get(t.pageIndex) ?? t.expectation.preOutsideChars;
    if (!verifyPageGraphicsAndText(pdfium, candDoc, t, adjusted, bPtr)) return null;
    const surviving = readPageChars(pdfium, candDoc, t.pageIndex);
    for (const raw of t.pageTokens) {
      const term = raw.trim();
      if ((term.length >= 2 || hasNonAscii(term)) && !surviving.includes(term)) {
        exclusiveTerms.add(term);
      }
    }
  }
  return exclusiveTerms;
}

function assertNoNonBodyLeaks(
  report: ReturnType<typeof verifyRedactionIntegrity>,
  preserveMetadata: boolean,
): void {
  const shouldIgnore = (location: string): boolean =>
    location === "bookmarks (/Outlines)" ||
    (preserveMetadata && (location === "document /Info" || location === "XMP /Metadata"));
  const leaks = report.nonBodyLeaks.filter((l) => !shouldIgnore(l.location));
  if (leaks.length > 0) {
    const locs = [...new Set(leaks.map((l) => l.location))].join(", ");
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Redacted information could not be removed from non-body PDF location(s): ${locs}.`,
      { details: { nonBodyRedactionFailure: "true" } },
    );
  }
  const uninspected = report.nonBodyUninspected.filter((u) => !shouldIgnore(u.location));
  if (uninspected.length > 0) {
    const locs = [...new Set(uninspected.map((u) => u.location))].join(", ");
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Could not verify redaction in non-body PDF location(s): ${locs}.`,
      { details: { nonBodyRedactionFailure: "true" } },
    );
  }
}

function hasUnverifiedLeak(
  candidateBytes: Uint8Array,
  exclusiveTerms: readonly string[],
  ignoredFallbackStreamObjNums: ReadonlySet<number>,
  core?: VellumCoreModule,
  preserveMetadata = false,
): boolean {
  if (exclusiveTerms.length === 0) return false;
  const ignoreList = [...ignoredFallbackStreamObjNums];
  const wasmCheck = core
    ? scrubAndVerifyPostRedaction(
        candidateBytes,
        {
          verifyIntegrity: true,
          verifyTerms: exclusiveTerms,
          ignoreStreamObjNums: ignoreList,
        },
        core,
      ).integrity
    : undefined;
  const report = wasmCheck ?? verifyRedactionIntegrity(candidateBytes, exclusiveTerms);
  if (report.bodyLeakedTerms.length > 0) return true;
  assertNoNonBodyLeaks(report, preserveMetadata);
  if (report.bodyUninspectedStreams === 0) return false;
  if (wasmCheck || ignoredFallbackStreamObjNums.size === 0) return true;
  // Ignore uninspected /Contents streams strictly belonging to pages already queued for
  // full raster fallback; any other uninspected stream still fails closed.
  const remaining = parseIndirectObjects(candidateBytes).filter(
    (o) => !ignoredFallbackStreamObjNums.has(o.objectNumber),
  );
  const extracted = extractPdfVerificationText(remaining);
  return extracted.uninspectedStreams > 0;
}

/**
 * Verifies every succeeded Type 3 batch target against `candidateBytes` in a single PDFium
 * load, runs a single `verifyRedactionIntegrity` pass over all exclusive redacted terms,
 * and imports all modified + font-pruned pages back into `docHandle` in one session.
 */
export function verifyAndImportType3Batch(
  pdfium: PdfiumModule,
  docHandle: number,
  sourceBytes: Uint8Array,
  candidateBytes: Uint8Array,
  targets: readonly Type3BatchVerifyTarget[],
  affectedPages: readonly number[],
  password?: string,
  beforeCommit?: () => void,
  ignoredFallbackStreamObjNums: ReadonlySet<number> = new Set(),
  core?: VellumCoreModule,
  preserveMetadata = false,
): Map<number, { removedCount: number; adjustedPreOutsideChars: number }> | null {
  if (candidateBytes.byteLength === 0 || targets.length === 0) return null;
  const adjustedMap = computeAdjustedPreChars(pdfium, sourceBytes, targets, password);
  const loaded = loadPdfBytesHandle(pdfium, candidateBytes, password);
  const bPtr = checkedMalloc(pdfium, 16, "type3 batch gfx check");
  try {
    const exclusiveTerms = collectExclusiveTerms(
      pdfium,
      loaded.docHandle,
      targets,
      adjustedMap,
      bPtr,
    );
    if (!exclusiveTerms) return null;
    if (
      hasUnverifiedLeak(
        candidateBytes,
        [...exclusiveTerms],
        ignoredFallbackStreamObjNums,
        core,
        preserveMetadata,
      )
    ) {
      return null;
    }
    const pagesToImport = [...new Set([...targets.map((t) => t.pageIndex), ...affectedPages])].sort(
      (a, b) => a - b,
    );
    beforeCommit?.();
    if (!importPagesBatch(pdfium, docHandle, loaded.docHandle, pagesToImport)) return null;
    const out = new Map<number, { removedCount: number; adjustedPreOutsideChars: number }>();
    for (const t of targets) {
      out.set(t.pageIndex, {
        removedCount: t.removedCount,
        adjustedPreOutsideChars: adjustedMap.get(t.pageIndex) ?? t.expectation.preOutsideChars,
      });
    }
    return out;
  } finally {
    pdfium._free(bPtr);
    pdfium._FPDF_CloseDocument(loaded.docHandle);
    pdfium._free(loaded.dataPtr);
  }
}

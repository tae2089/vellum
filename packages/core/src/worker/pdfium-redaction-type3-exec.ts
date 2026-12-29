import type { AnnotationRect } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import { detectPdfEncryptionState } from "../pdf-object-parser.js";
import type { PageInfo } from "../types.js";
import { scrubAndVerifyPostRedaction } from "./pdf-redact-post-wasm-bridge.js";
import {
  markDocNeedsPostSaveAnnotScrub,
  withoutPostSaveAnnotScrub,
} from "./pdf-redact-save-hook.js";
import { tryRedactType3PagesBatchViaStream } from "./pdf-type3-page-redact.js";
import { savePdfDocument } from "./pdfium-page-ops.js";
import type { PdfBox } from "./pdfium-redaction.js";
import { redactPageAnnotations } from "./pdfium-redaction-annot.js";
import { extractTextInBoxes } from "./pdfium-redaction-metadata.js";
import { redactPageObjects } from "./pdfium-redaction-page.js";
import { type PageTextWorkBudget, redactType3PageViaRaster } from "./pdfium-redaction-partial.js";
import {
  countUnredactedChars,
  padDegenerateBox,
  pageObjectsUseType3Font,
  pageUsesType3Font,
  readPageCropBox,
} from "./pdfium-redaction-type3.js";
import {
  canVerifySavedBytes,
  countUnredactedGraphics,
  type SavedPageRedactionExpectation,
} from "./pdfium-redaction-verify.js";
import type { PdfiumModule, VellumCoreModule } from "./pdfium-types.js";
import { checkedMalloc } from "./wasm-memory.js";

export interface PhaseAPageOutcome {
  type3Target?: Type3PageBatchTarget;
  removed?: number;
  widenedCount?: number;
  expectation?: SavedPageRedactionExpectation;
}

export function runPhaseABatch(
  pdfium: PdfiumModule,
  docHandle: number,
  pages: readonly PageInfo[],
  grouped: ReadonlyMap<number, AnnotationRect[]>,
  budget: PageTextWorkBudget,
  redactedFieldNames: Set<string> | undefined,
  docBytes: Uint8Array | undefined,
  redactedTokens: Set<string> | undefined,
  resolveBoxes: (
    page: number,
    pageInfo: PageInfo,
    rects: AnnotationRect[],
    cropBox: PdfBox,
    boundsPtr: number,
  ) => PdfBox[],
  commitMasks: (page: number, pageIndex: number, boxes: readonly PdfBox[]) => void,
) {
  let removedObjects = 0;
  let appliedRegions = 0;
  let nonType3Modified = false;
  let anyType3AnnotsRemoved = false;
  const warnings: string[] = [];
  const expectations: SavedPageRedactionExpectation[] = [];
  const type3Targets: Type3PageBatchTarget[] = [];
  for (const [pageIndex, rects] of grouped.entries()) {
    const pageInfo = pages[pageIndex];
    if (!pageInfo) continue;
    const outcome = runPhaseAPage(
      pdfium,
      docHandle,
      pageInfo,
      rects,
      budget,
      redactedFieldNames,
      pageUsesType3Font(docBytes, pageIndex),
      redactedTokens,
      resolveBoxes,
      commitMasks,
    );
    appliedRegions += rects.length;
    if (outcome.type3Target) {
      if (outcome.type3Target.removedAnnots > 0) anyType3AnnotsRemoved = true;
      type3Targets.push(outcome.type3Target);
      continue;
    }
    nonType3Modified = true;
    removedObjects += outcome.removed ?? 0;
    if (outcome.expectation) expectations.push(outcome.expectation);
    if ((outcome.widenedCount ?? 0) > 0) {
      warnings.push(
        `Page ${pageIndex + 1} removed ${outcome.widenedCount} object(s) wholly because partial redaction was unavailable.`,
      );
    }
  }
  return {
    removedObjects,
    appliedRegions,
    needsFreshSnapshot: nonType3Modified || anyType3AnnotsRemoved,
    anyAnnotsRemoved: anyType3AnnotsRemoved,
    warnings,
    expectations,
    type3Targets,
  };
}

function runPhaseAPage(
  pdfium: PdfiumModule,
  docHandle: number,
  pageInfo: PageInfo,
  rects: AnnotationRect[],
  budget: PageTextWorkBudget,
  redactedFieldNames: Set<string> | undefined,
  useType3ByBytes: boolean,
  redactedTokens: Set<string> | undefined,
  resolveBoxes: (
    page: number,
    pageInfo: PageInfo,
    rects: AnnotationRect[],
    cropBox: PdfBox,
    boundsPtr: number,
  ) => PdfBox[],
  commitMasks: (page: number, pageIndex: number, boxes: readonly PdfBox[]) => void,
): PhaseAPageOutcome {
  const page = pdfium._FPDF_LoadPage(docHandle, pageInfo.pageIndex);
  if (!page) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Failed to load page ${pageInfo.pageIndex + 1} for redaction.`,
      { details: { pageIndex: pageInfo.pageIndex } },
    );
  }
  const boundsPtr = checkedMalloc(pdfium, 16, "redaction bounds");
  try {
    const [cx0, cy0, cx1, cy1] = readPageCropBox(pdfium, page, pageInfo);
    const boxes = resolveBoxes(
      page,
      pageInfo,
      rects,
      { left: cx0, bottom: cy0, right: cx1, top: cy1 },
      boundsPtr,
    ).map(padDegenerateBox);
    const pageTokens = extractTextInBoxes(pdfium, page, boxes);
    if (redactedTokens) for (const token of pageTokens) redactedTokens.add(token);
    const effectiveType3 = useType3ByBytes || pageObjectsUseType3Font(pdfium, page);
    const preUnredacted = countUnredactedChars(pdfium, page, boxes);
    const expectation: SavedPageRedactionExpectation = {
      pageIndex: pageInfo.pageIndex,
      boxes,
      preOutsideChars: preUnredacted,
      preOutsideGraphics: countUnredactedGraphics(pdfium, page, boxes, pageInfo.pageIndex),
      strictPreservation: !effectiveType3,
    };
    if (effectiveType3) {
      const removedAnnots = redactPageAnnotations(
        pdfium,
        docHandle,
        page,
        boxes,
        boundsPtr,
        redactedFieldNames,
      );
      return {
        type3Target: {
          pageIndex: pageInfo.pageIndex,
          pageInfo,
          boxes,
          pageTokens,
          removedAnnots,
          expectation,
        },
      };
    }
    const objRes = redactPageObjects(pdfium, docHandle, page, boxes, boundsPtr, budget);
    const removedAnnots = redactPageAnnotations(
      pdfium,
      docHandle,
      page,
      boxes,
      boundsPtr,
      redactedFieldNames,
    );
    commitMasks(page, pageInfo.pageIndex, boxes);
    const strictPreservation = objRes.widenedCount === 0;
    if (
      strictPreservation &&
      preUnredacted > 0 &&
      countUnredactedChars(pdfium, page, boxes) < preUnredacted
    ) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Redaction removed unexpected text outside masked region on page ${pageInfo.pageIndex + 1}.`,
        { details: { pageIndex: pageInfo.pageIndex } },
      );
    }
    return {
      removed: objRes.removed + removedAnnots,
      widenedCount: objRes.widenedCount,
      expectation: { ...expectation, strictPreservation },
    };
  } finally {
    pdfium._free(boundsPtr);
    pdfium._FPDF_ClosePage(page);
  }
}

export interface Type3PageBatchTarget {
  pageIndex: number;
  pageInfo: PageInfo;
  boxes: PdfBox[];
  pageTokens: string[];
  removedAnnots: number;
  expectation: SavedPageRedactionExpectation;
}

export interface Type3BatchExecResult {
  removedObjects: number;
  rasterizedPages: number[];
  warnings: string[];
  expectations: SavedPageRedactionExpectation[];
}

function applyAnnotPreScrubIfNeeded(
  pdfium: PdfiumModule,
  docHandle: number,
  sourceBytes: Uint8Array,
  annotScrub?: {
    redactedFieldNames: ReadonlySet<string>;
    redactedAnnotNames: ReadonlySet<string>;
    pruneUnreachable: boolean;
  },
  redactedTokens?: ReadonlySet<string>,
  core?: VellumCoreModule,
  preserveMetadata = false,
): Uint8Array {
  if (detectPdfEncryptionState(sourceBytes) !== "unencrypted") return sourceBytes;
  const scrubSideCopies = !preserveMetadata || Boolean(redactedTokens && redactedTokens.size > 0);
  const scrubAnnots = Boolean(
    annotScrub &&
      (annotScrub.pruneUnreachable ||
        annotScrub.redactedFieldNames.size > 0 ||
        annotScrub.redactedAnnotNames.size > 0),
  );
  if (!scrubSideCopies && !scrubAnnots) return sourceBytes;
  if (scrubAnnots && annotScrub) {
    markDocNeedsPostSaveAnnotScrub(pdfium, docHandle, {
      ...annotScrub,
      redactionApplied: true,
      preserveMetadata,
      core,
    });
  }
  return scrubAndVerifyPostRedaction(
    sourceBytes,
    {
      scrubSideCopies,
      preserveMetadata,
      redactedTokens: scrubSideCopies && redactedTokens ? [...redactedTokens] : [],
      scrubAnnots,
      redactedFieldNames: annotScrub ? [...annotScrub.redactedFieldNames] : [],
      redactedAnnotNames: annotScrub ? [...annotScrub.redactedAnnotNames] : [],
      pruneUnreachableAnnots: Boolean(annotScrub?.pruneUnreachable),
    },
    core,
  ).bytes;
}

/**
 * Executes all Type 3 pages collected in Phase A as a single-pass content-stream batch
 * (parsing, pruning, rebuilding, verifying, and importing once), falling back to raster
 * only for pages that fail stream rewriting or verification (#3955).
 */
export function executeType3BatchRedactions(
  pdfium: PdfiumModule,
  docHandle: number,
  targets: readonly Type3PageBatchTarget[],
  commitMasks: (page: number, pageIndex: number, boxes: readonly PdfBox[]) => void,
  sourceDocBytes: Uint8Array | undefined,
  needsFreshSnapshot: boolean,
  password?: string,
  core?: VellumCoreModule,
  annotScrub?: {
    redactedFieldNames: ReadonlySet<string>;
    redactedAnnotNames: ReadonlySet<string>;
    pruneUnreachable: boolean;
  },
  redactedTokens?: ReadonlySet<string>,
  preserveMetadata = false,
  reloadDocBytes?: (bytes: Uint8Array) => number,
): Type3BatchExecResult {
  const result: Type3BatchExecResult = {
    removedObjects: 0,
    rasterizedPages: [],
    warnings: [],
    expectations: [],
  };
  if (targets.length === 0) return result;

  let currentDocHandle = docHandle;
  const reloadWrapped = reloadDocBytes
    ? (next: Uint8Array) => {
        currentDocHandle = reloadDocBytes(next);
        return currentDocHandle;
      }
    : undefined;
  let fallbackTargets: readonly Type3PageBatchTarget[] = targets;
  if (canVerifySavedBytes(pdfium)) {
    const rawSource =
      needsFreshSnapshot || !sourceDocBytes
        ? withoutPostSaveAnnotScrub(() => new Uint8Array(savePdfDocument(pdfium, currentDocHandle)))
        : sourceDocBytes;
    const sourceBytes = applyAnnotPreScrubIfNeeded(
      pdfium,
      currentDocHandle,
      rawSource,
      annotScrub,
      redactedTokens,
      core,
      preserveMetadata,
    );
    const batch = tryRedactType3PagesBatchViaStream(
      pdfium,
      currentDocHandle,
      sourceBytes,
      targets.map((t) => ({
        pageIndex: t.pageIndex,
        boxes: t.boxes,
        expectation: t.expectation,
        pageTokens: t.pageTokens,
      })),
      password,
      undefined,
      core,
      preserveMetadata,
      reloadWrapped,
    );
    const fallbacks: Type3PageBatchTarget[] = [];
    for (const target of targets) {
      const hit = batch.succeeded.get(target.pageIndex);
      if (hit) {
        result.removedObjects += hit.removedCount + target.removedAnnots;
        result.expectations.push({
          ...target.expectation,
          preOutsideChars: hit.adjustedPreOutsideChars,
          strictPreservation: true,
        });
      } else {
        fallbacks.push(target);
      }
    }
    fallbackTargets = fallbacks;
  }

  for (const target of fallbackTargets) {
    const page = pdfium._FPDF_LoadPage(currentDocHandle, target.pageIndex);
    if (!page) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Failed to load page ${target.pageIndex + 1} for Type 3 raster fallback.`,
        { details: { pageIndex: target.pageIndex } },
      );
    }
    try {
      const rasterRemoved = redactType3PageViaRaster(
        pdfium,
        currentDocHandle,
        page,
        target.pageInfo,
        target.boxes,
      );
      commitMasks(page, target.pageIndex, target.boxes);
      result.removedObjects += rasterRemoved + target.removedAnnots;
      result.rasterizedPages.push(target.pageIndex);
      result.warnings.push(
        `Page ${target.pageIndex + 1} uses Type 3 fonts and was turned into an image: none of its text can be searched, selected or copied any more.`,
      );
      result.expectations.push({ ...target.expectation, strictPreservation: false });
    } finally {
      pdfium._FPDF_ClosePage(page);
    }
  }
  return result;
}

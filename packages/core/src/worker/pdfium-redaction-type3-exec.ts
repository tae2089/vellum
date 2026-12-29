import type { PageInfo } from "../types.js";
import { tryRedactType3PageViaStream } from "./pdf-type3-page-redact.js";
import { savePdfDocument } from "./pdfium-page-ops.js";
import type { PdfBox } from "./pdfium-redaction.js";
import { redactPageAnnotations } from "./pdfium-redaction-annot.js";
import { redactType3PageViaRaster } from "./pdfium-redaction-partial.js";
import {
  canVerifySavedBytes,
  type SavedPageRedactionExpectation,
} from "./pdfium-redaction-verify.js";
import type { PdfiumModule } from "./pdfium-types.js";

export interface SinglePageRedactResult {
  removed: number;
  widenedCount: number;
  rasterized: boolean;
  updatedBytes?: Uint8Array;
  expectation: SavedPageRedactionExpectation;
}

export function redactType3SinglePage(
  pdfium: PdfiumModule,
  docHandle: number,
  page: number,
  pageInfo: PageInfo,
  boxes: PdfBox[],
  boundsPtr: number,
  expectation: SavedPageRedactionExpectation,
  pageTokens: string[],
  commitMasks: () => void,
  redactedFieldNames?: Set<string>,
  workingDocBytes?: Uint8Array,
  password?: string,
  closePage?: () => void,
): SinglePageRedactResult {
  const removedAnnots = redactPageAnnotations(
    pdfium,
    docHandle,
    page,
    boxes,
    boundsPtr,
    redactedFieldNames,
  );
  if (canVerifySavedBytes(pdfium)) {
    const sourceBytes =
      removedAnnots > 0 || !workingDocBytes
        ? new Uint8Array(savePdfDocument(pdfium, docHandle))
        : workingDocBytes;
    const streamRes = tryRedactType3PageViaStream(
      pdfium,
      docHandle,
      sourceBytes,
      pageInfo.pageIndex,
      boxes,
      expectation,
      pageTokens,
      password,
      closePage,
    );
    if (streamRes.ok) {
      return {
        removed: streamRes.removedCount + removedAnnots,
        widenedCount: 0,
        rasterized: false,
        updatedBytes: streamRes.bytes,
        expectation: {
          ...expectation,
          preOutsideChars: streamRes.adjustedPreOutsideChars ?? expectation.preOutsideChars,
          strictPreservation: true,
        },
      };
    }
  }
  const rasterRemoved = redactType3PageViaRaster(pdfium, docHandle, page, pageInfo, boxes);
  commitMasks();
  return {
    removed: rasterRemoved + removedAnnots,
    widenedCount: 0,
    rasterized: true,
    expectation: { ...expectation, strictPreservation: false },
  };
}

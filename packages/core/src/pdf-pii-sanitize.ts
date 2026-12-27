import { concatBytes } from "./pdf-crypto.js";
import { assertUnencryptedPdf } from "./pdf-page-tree.js";
import { encodeRawLatin1 } from "./pdf-raw-latin1.js";
import { processSanitizedPdfObject } from "./pdf-sanitize-dict.js";
import {
  appendSanitizedObjectChunk,
  assertClassicXrefPdf,
  buildSanitizedXrefTrailer,
  filterReachableSanitizedObjects,
  hasResidualFormEntries,
  type SanitizeCategoryLike,
  type SanitizedObjectEntry,
  verifySanitizedOutput,
} from "./pdf-sanitize-verify.js";

export {
  detectPiiInPages,
  PII_DETECTION_DISCLAIMER,
  type PiiCategory,
  type PiiCustomPattern,
  type PiiDetectionMatch,
  type PiiDetectionOptions,
} from "./pdf-pii-detect.js";

const PDF_HEADER = encodeRawLatin1("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");

export type SanitizeCategory = SanitizeCategoryLike;

export interface SanitizePdfOptions {
  categories?: readonly SanitizeCategory[];
}

export interface SanitizePdfResult {
  bytes: Uint8Array;
  removedCategories: SanitizeCategory[];
  removedCount: number;
  warnings?: string[];
}

const DEFAULT_SANITIZE_CATEGORIES: readonly SanitizeCategory[] = [
  "metadata",
  "javascript",
  "attachments",
  "annotations",
  "actions",
  "forms",
];

/**
 * Strips hidden metadata, JavaScript, launch/open actions, embedded attachments,
 * annotations, and/or form data (`/AcroForm`, `/XFA`) from a PDF, garbage-collects
 * unreachable orphan payloads, and verifies the rebuilt single-xref output (#815, #861, #964).
 */
export function sanitizePdfDocument(
  pdfBytes: Uint8Array,
  options: SanitizePdfOptions = {},
): SanitizePdfResult {
  assertUnencryptedPdf(pdfBytes, "sanitize PDF");
  const { rootObjNum, infoObjNum, objects } = assertClassicXrefPdf(pdfBytes, "sanitize PDF");
  const categories = new Set<SanitizeCategory>(options.categories ?? DEFAULT_SANITIZE_CATEGORIES);
  const removedSet = new Set<SanitizeCategory>();
  let removedCount = 0;

  const stripInfo = categories.has("metadata") && infoObjNum > 0;
  if (stripInfo) {
    removedSet.add("metadata");
    removedCount += 1;
  }

  const sanitizedEntries: SanitizedObjectEntry[] = [];
  for (const obj of objects) {
    if (stripInfo && obj.objectNumber === infoObjNum) continue;
    const next = processSanitizedPdfObject(obj.bodyBytes, categories, removedSet);
    removedCount += next.count;
    sanitizedEntries.push({
      objectNumber: obj.objectNumber,
      generationNumber: obj.generationNumber,
      dict: next.dict,
      streamData: next.streamData,
    });
  }

  const keptInfoNum = !stripInfo && infoObjNum > 0 ? infoObjNum : 0;
  const roots = keptInfoNum > 0 ? [rootObjNum, keptInfoNum] : [rootObjNum];
  const reachable = filterReachableSanitizedObjects(sanitizedEntries, roots);
  removedCount += sanitizedEntries.length - reachable.length;

  const chunks: Uint8Array[] = [PDF_HEADER];
  const offsets = new Map<number, number>();
  const generations = new Map<number, number>();
  let cursor = PDF_HEADER.byteLength;
  let maxId = rootObjNum;
  for (const entry of reachable) {
    maxId = Math.max(maxId, entry.objectNumber);
    offsets.set(entry.objectNumber, cursor);
    generations.set(entry.objectNumber, entry.generationNumber);
    cursor += appendSanitizedObjectChunk(
      chunks,
      entry.objectNumber,
      entry.generationNumber,
      entry.dict,
      entry.streamData,
    );
  }
  chunks.push(
    buildSanitizedXrefTrailer(maxId + 1, rootObjNum, keptInfoNum, offsets, cursor, generations),
  );
  const outputBytes = concatBytes(chunks);
  verifySanitizedOutput(outputBytes, [...categories], rootObjNum);
  const warnings: string[] = [];
  if (
    categories.has("annotations") &&
    !categories.has("forms") &&
    hasResidualFormEntries(outputBytes)
  ) {
    warnings.push(
      "Annotations were removed, but form data (/AcroForm or /XFA) remains in the document. Include the 'forms' sanitize category to remove it.",
    );
  }
  return {
    bytes: outputBytes,
    removedCategories: [...removedSet],
    removedCount,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

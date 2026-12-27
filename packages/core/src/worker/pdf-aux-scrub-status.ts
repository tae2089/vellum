import { VellumError } from "../errors.js";
import { scrubAltTextMetadata } from "../pdf-alt-text-scrub.js";
import { formatClassicXref, xrefReference } from "../pdf-classic-xref.js";
import { concatBytes } from "../pdf-crypto.js";
import { stripBalancedPdfDictEntry } from "../pdf-dict-strip.js";
import { detectPdfEncryptionState, type PdfEncryptionState } from "../pdf-encrypt-detect.js";
import {
  hasCompressedObjectOrXrefStream,
  hasPdfByteToken,
  parseIndirectObjects,
  splitObjectStream,
} from "../pdf-object-parser.js";
import {
  decodeLatin1Fast,
  decodeRawLatin1,
  decodeTrailerTail,
  encodeRawLatin1,
} from "../pdf-raw-latin1.js";

const PDF_HEADER = encodeRawLatin1("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");

export type AuxScrubStatus = "cleaned" | "not-applicable" | "unable-to-clean";

export interface AuxScrubCategoryReport {
  status: AuxScrubStatus;
  cleanedCount: number;
  reason?: string;
}

export interface AuxScrubReport {
  status: AuxScrubStatus;
  encryptionState: PdfEncryptionState;
  decryptedForScrub: boolean;
  bytes: Uint8Array;
  warnings: string[];
  categories: {
    thumbnails: AuxScrubCategoryReport;
    pieceInfo: AuxScrubCategoryReport;
    altText: AuxScrubCategoryReport;
  };
  scrubbedThumbCount: number;
  scrubbedPieceInfoCount: number;
  scrubbedAltCount: number;
  unverifiableCount: number;
}

export interface AuxScrubOptions {
  /** Decrypt callback invoked when `detectPdfEncryptionState(bytes) === "encrypted"`. */
  decrypt?: (encryptedBytes: Uint8Array) => Uint8Array;
  /** Optional re-encrypt callback to restore encryption after scrubbing plaintext bytes. */
  reEncrypt?: (cleanedPlainBytes: Uint8Array) => Uint8Array;
  /** Throw `VellumError("PAGE_OPERATION_FAILED")` instead of returning `status: "unable-to-clean"`. */
  strict?: boolean;
}

export interface AuxScrubComparison {
  statusesMatch: boolean;
  countsMatch: boolean;
  equivalent: boolean;
  differences: string[];
}

function makeUnableReport(
  bytes: Uint8Array,
  encryptionState: PdfEncryptionState,
  decryptedForScrub: boolean,
  reason: string,
  strict?: boolean,
): AuxScrubReport {
  if (strict) {
    throw new VellumError("PAGE_OPERATION_FAILED", reason);
  }
  const cat: AuxScrubCategoryReport = { status: "unable-to-clean", cleanedCount: 0, reason };
  return {
    status: "unable-to-clean",
    encryptionState,
    decryptedForScrub,
    bytes,
    warnings: [reason],
    categories: { thumbnails: cat, pieceInfo: cat, altText: cat },
    scrubbedThumbCount: 0,
    scrubbedPieceInfoCount: 0,
    scrubbedAltCount: 0,
    unverifiableCount: 1,
  };
}

function categoryStatus(cleanedCount: number, unverifiableReason?: string): AuxScrubCategoryReport {
  if (unverifiableReason) {
    return { status: "unable-to-clean", cleanedCount, reason: unverifiableReason };
  }
  return cleanedCount > 0
    ? { status: "cleaned", cleanedCount }
    : { status: "not-applicable", cleanedCount: 0 };
}

function overallStatus(cats: AuxScrubReport["categories"]): AuxScrubStatus {
  const list = [cats.thumbnails.status, cats.pieceInfo.status, cats.altText.status];
  if (list.includes("unable-to-clean")) return "unable-to-clean";
  if (list.includes("cleaned")) return "cleaned";
  return "not-applicable";
}

function rebuildEntries(
  entries: readonly {
    objectNumber: number;
    generationNumber: number;
    dict: string;
    streamData: Uint8Array | null;
  }[],
  rootObjNum: number,
  infoObjNum: number,
): Uint8Array {
  const chunks: Uint8Array[] = [PDF_HEADER];
  const offsets = new Map<number, number>();
  const generations = new Map<number, number>();
  let cursor = PDF_HEADER.byteLength;
  let maxId = rootObjNum;
  for (const e of entries) {
    maxId = Math.max(maxId, e.objectNumber);
    offsets.set(e.objectNumber, cursor);
    generations.set(e.objectNumber, e.generationNumber);
    const finalDict =
      e.streamData !== null
        ? stripBalancedPdfDictEntry(e.dict, "/Length").text.replace(
            />>\s*$/,
            ` /Length ${e.streamData.byteLength} >>`,
          )
        : e.dict;
    const head = encodeRawLatin1(`${e.objectNumber} ${e.generationNumber} obj\n${finalDict}`);
    chunks.push(head);
    cursor += head.byteLength;
    if (e.streamData === null) {
      const tail = encodeRawLatin1("\nendobj\n");
      chunks.push(tail);
      cursor += tail.byteLength;
    } else {
      const sHead = encodeRawLatin1("\nstream\n");
      const sTail = encodeRawLatin1("\nendstream\nendobj\n");
      chunks.push(sHead, e.streamData, sTail);
      cursor += sHead.byteLength + e.streamData.byteLength + sTail.byteLength;
    }
  }
  const xref = formatClassicXref(offsets, generations);
  const rootRef = xrefReference(rootObjNum, generations);
  const infoPart = infoObjNum > 0 ? ` /Info ${xrefReference(infoObjNum, generations)}` : "";
  chunks.push(
    encodeRawLatin1(
      `${xref}trailer\n<< /Size ${maxId + 1} /Root ${rootRef}${infoPart} >>\nstartxref\n${cursor}\n%%EOF\n`,
    ),
  );
  return concatBytes(chunks);
}

function scrubPlainAuxMetadata(
  plainBytes: Uint8Array,
  redactedTokens: readonly string[],
  encryptionState: PdfEncryptionState,
  decryptedForScrub: boolean,
  strict?: boolean,
): AuxScrubReport {
  if (
    (hasPdfByteToken(plainBytes, "/ObjStm") || hasPdfByteToken(plainBytes, "/XRef")) &&
    hasCompressedObjectOrXrefStream(decodeLatin1Fast(plainBytes))
  ) {
    return makeUnableReport(
      plainBytes,
      encryptionState,
      decryptedForScrub,
      "Unable to clean auxiliary metadata: compressed /ObjStm or /XRef stream detected.",
      strict,
    );
  }
  const tail = decodeTrailerTail(plainBytes);
  const rootMatch = /\/Root\s+(\d+)\s+\d+\s+R\b/.exec(tail);
  const infoMatch = /\/Info\s+(\d+)\s+\d+\s+R\b/.exec(tail);
  if (!rootMatch?.[1]) {
    return makeUnableReport(
      plainBytes,
      encryptionState,
      decryptedForScrub,
      "Unable to clean auxiliary metadata: missing /Root trailer reference.",
      strict,
    );
  }
  const rootObjNum = Number.parseInt(rootMatch[1], 10);
  const infoObjNum = infoMatch?.[1] ? Number.parseInt(infoMatch[1], 10) : 0;

  let thumbCount = 0;
  let pieceCount = 0;
  let changed = false;
  const processed = parseIndirectObjects(plainBytes).map((obj) => {
    const sp = splitObjectStream(obj.bodyBytes);
    let dict = decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes);
    const streamData = sp ? obj.bodyBytes.subarray(sp.dataStart, sp.dataEnd) : null;
    const thumb = stripBalancedPdfDictEntry(dict, "/Thumb");
    if (thumb.removed > 0) {
      dict = thumb.text;
      thumbCount += thumb.removed;
      changed = true;
    }
    const piece = stripBalancedPdfDictEntry(dict, "/PieceInfo");
    if (piece.removed > 0) {
      dict = piece.text;
      pieceCount += piece.removed;
      changed = true;
    }
    return {
      objectNumber: obj.objectNumber,
      generationNumber: obj.generationNumber,
      dict,
      streamData,
    };
  });

  const afterDictStrip = changed ? rebuildEntries(processed, rootObjNum, infoObjNum) : plainBytes;
  const alt = scrubAltTextMetadata(afterDictStrip, redactedTokens);
  const altUnverifiableReason =
    alt.unverifiableCount > 0 ? (alt.warnings[0] ?? "Unverifiable alt-text entries.") : undefined;

  if (strict && alt.unverifiableCount > 0) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      altUnverifiableReason ?? "Unable to verify alt-text scrub.",
    );
  }

  const categories: AuxScrubReport["categories"] = {
    thumbnails: categoryStatus(thumbCount),
    pieceInfo: categoryStatus(pieceCount),
    altText: categoryStatus(alt.scrubbedAltCount, altUnverifiableReason),
  };
  return {
    status: overallStatus(categories),
    encryptionState,
    decryptedForScrub,
    bytes: alt.bytes,
    warnings: [...new Set(alt.warnings)],
    categories,
    scrubbedThumbCount: thumbCount,
    scrubbedPieceInfoCount: pieceCount,
    scrubbedAltCount: alt.scrubbedAltCount,
    unverifiableCount: alt.unverifiableCount,
  };
}

/**
 * Scrubs auxiliary redaction metadata (`/Thumb`, `/PieceInfo`, and decoded `/Alt`/`/ActualText`/`/E`)
 * with explicit 3-state reporting (`cleaned` / `not-applicable` / `unable-to-clean`) across both
 * unencrypted and encrypted PDFs (#1339, #1560).
 */
export function scrubAuxMetadataWithStatus(
  pdfBytes: Uint8Array,
  redactedTokens: readonly string[],
  options: AuxScrubOptions = {},
): AuxScrubReport {
  const encState = detectPdfEncryptionState(pdfBytes);
  if (encState === "unknown") {
    return makeUnableReport(
      pdfBytes,
      encState,
      false,
      "Unable to clean auxiliary metadata: PDF encryption status could not be determined.",
      options.strict,
    );
  }
  if (encState === "unencrypted") {
    return scrubPlainAuxMetadata(pdfBytes, redactedTokens, encState, false, options.strict);
  }
  if (!options.decrypt) {
    return makeUnableReport(
      pdfBytes,
      encState,
      false,
      "Unable to clean auxiliary metadata: document is encrypted and no decrypt callback was provided.",
      options.strict,
    );
  }
  let plain: Uint8Array;
  try {
    plain = options.decrypt(pdfBytes);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return makeUnableReport(
      pdfBytes,
      encState,
      false,
      `Unable to clean auxiliary metadata: decryption failed (${detail}).`,
      options.strict,
    );
  }
  if (detectPdfEncryptionState(plain) !== "unencrypted") {
    return makeUnableReport(
      pdfBytes,
      encState,
      false,
      "Unable to clean auxiliary metadata: decrypted output is still encrypted or invalid.",
      options.strict,
    );
  }
  const report = scrubPlainAuxMetadata(plain, redactedTokens, encState, true, options.strict);
  if (!options.reEncrypt) return report;
  try {
    return { ...report, bytes: options.reEncrypt(report.bytes) };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return makeUnableReport(
      pdfBytes,
      encState,
      true,
      `Unable to restore encryption after cleaning auxiliary metadata (${detail}).`,
      options.strict,
    );
  }
}

/** Compares auxiliary scrub reports (e.g., encrypted vs unencrypted copy of the same document) (#1339). */
export function compareAuxScrubReports(a: AuxScrubReport, b: AuxScrubReport): AuxScrubComparison {
  const differences: string[] = [];
  if (a.status !== b.status) differences.push(`status: ${a.status} !== ${b.status}`);
  for (const key of ["thumbnails", "pieceInfo", "altText"] as const) {
    if (a.categories[key].status !== b.categories[key].status) {
      differences.push(
        `categories.${key}.status: ${a.categories[key].status} !== ${b.categories[key].status}`,
      );
    }
    if (a.categories[key].cleanedCount !== b.categories[key].cleanedCount) {
      differences.push(
        `categories.${key}.cleanedCount: ${a.categories[key].cleanedCount} !== ${b.categories[key].cleanedCount}`,
      );
    }
  }
  const statusesMatch =
    a.status === b.status &&
    a.categories.thumbnails.status === b.categories.thumbnails.status &&
    a.categories.pieceInfo.status === b.categories.pieceInfo.status &&
    a.categories.altText.status === b.categories.altText.status;
  const countsMatch =
    a.scrubbedThumbCount === b.scrubbedThumbCount &&
    a.scrubbedPieceInfoCount === b.scrubbedPieceInfoCount &&
    a.scrubbedAltCount === b.scrubbedAltCount &&
    a.unverifiableCount === b.unverifiableCount;
  return {
    statusesMatch,
    countsMatch,
    equivalent: statusesMatch && countsMatch && differences.length === 0,
    differences,
  };
}

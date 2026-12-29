import { VellumError } from "../errors.js";
import { formatClassicXref, xrefReference } from "../pdf-classic-xref.js";
import { concatBytes } from "../pdf-crypto.js";
import { hasPdfDictKeyEntry, stripBalancedPdfDictEntry } from "../pdf-dict-strip.js";
import {
  hasCompressedObjectOrXrefStream,
  hasPdfByteToken,
  isPdfEncryptedOrUnknown,
  parseIndirectObjects,
  splitObjectStream,
} from "../pdf-object-parser.js";
import {
  decodeLatin1Fast,
  decodeRawLatin1,
  decodeTrailerTail,
  encodeRawLatin1,
} from "../pdf-raw-latin1.js";
import { filterReachableSanitizedObjects } from "../pdf-sanitize-verify.js";
import {
  extractTextInBoxes,
  scrubMarkedContentStream,
  stripAltKeysIfMatching,
} from "./pdfium-redaction-side-helpers.js";

export { extractTextInBoxes };

const PDF_HEADER = encodeRawLatin1("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");

export interface RedactionSideCopyResult {
  bytes: Uint8Array;
  warnings: string[];
  scrubbedThumbCount: number;
  scrubbedPieceInfoCount: number;
  scrubbedAltCount: number;
}

function appendObjectBytes(
  chunks: Uint8Array[],
  objNum: number,
  genNum: number,
  dict: string,
  streamData: Uint8Array | null,
): number {
  const finalDict =
    streamData !== null
      ? stripBalancedPdfDictEntry(dict, "/Length").text.replace(
          />>\s*$/,
          ` /Length ${streamData.byteLength} >>`,
        )
      : dict;
  const head = encodeRawLatin1(`${objNum} ${genNum} obj\n${finalDict}`);
  chunks.push(head);
  if (streamData === null) {
    const end = encodeRawLatin1("\nendobj\n");
    chunks.push(end);
    return head.byteLength + end.byteLength;
  }
  const sHead = encodeRawLatin1("\nstream\n");
  const sTail = encodeRawLatin1("\nendstream\nendobj\n");
  chunks.push(sHead, streamData, sTail);
  return head.byteLength + sHead.byteLength + streamData.byteLength + sTail.byteLength;
}

function warnMatchingDict(
  label: string,
  dict: string,
  tokens: readonly string[],
  warnings: string[],
): void {
  const hit = tokens.find((t) => t.length >= 2 && dict.toLowerCase().includes(t.toLowerCase()));
  if (hit) {
    warnings.push(`Redacted text "${hit}" may still remain in PDF ${label}.`);
  }
}

function rebuildPdfFromEntries(
  processed: readonly {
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
  for (const entry of processed) {
    maxId = Math.max(maxId, entry.objectNumber);
    offsets.set(entry.objectNumber, cursor);
    generations.set(entry.objectNumber, entry.generationNumber);
    cursor += appendObjectBytes(
      chunks,
      entry.objectNumber,
      entry.generationNumber,
      entry.dict,
      entry.streamData,
    );
  }
  const size = maxId + 1;
  const xref = formatClassicXref(offsets, generations);
  const rootRef = xrefReference(rootObjNum, generations);
  const infoEntry = infoObjNum > 0 ? ` /Info ${xrefReference(infoObjNum, generations)}` : "";
  const trailer = `trailer\n<< /Size ${size} /Root ${rootRef}${infoEntry} >>\nstartxref\n${cursor}\n%%EOF\n`;
  chunks.push(encodeRawLatin1(xref + trailer));
  return concatBytes(chunks);
}

interface ScrubCounters {
  scrubbedThumbCount: number;
  scrubbedPieceInfoCount: number;
  scrubbedAltCount: number;
  changed: boolean;
}

function scrubSingleIndirectObject(
  obj: ReturnType<typeof parseIndirectObjects>[number],
  infoObjNum: number,
  redactedTokens: readonly string[],
  warnings: string[],
  counters: ScrubCounters,
) {
  const sp = splitObjectStream(obj.bodyBytes);
  let dict = decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes);
  let outStream = sp ? obj.bodyBytes.subarray(sp.dataStart, sp.dataEnd) : null;
  if (obj.objectNumber === infoObjNum) {
    warnMatchingDict("document /Info", dict, redactedTokens, warnings);
  }
  if (/\/Title\s*[<(]/.test(dict)) {
    warnMatchingDict("bookmarks (/Outlines)", dict, redactedTokens, warnings);
  }
  const thumb = stripBalancedPdfDictEntry(dict, "/Thumb");
  if (thumb.removed > 0) {
    dict = thumb.text;
    counters.scrubbedThumbCount += thumb.removed;
    counters.changed = true;
  }
  const piece = stripBalancedPdfDictEntry(dict, "/PieceInfo");
  if (piece.removed > 0) {
    dict = piece.text;
    counters.scrubbedPieceInfoCount += piece.removed;
    counters.changed = true;
  }
  if (redactedTokens.length > 0 && /\/(?:Alt|ActualText|E)\s*[<(]/.test(dict)) {
    const alt = stripAltKeysIfMatching(dict, redactedTokens);
    if (alt.removed > 0) {
      dict = alt.dict;
      counters.scrubbedAltCount += alt.removed;
      counters.changed = true;
    }
  }
  if (redactedTokens.length > 0 && outStream && !/\/Subtype\s*\/Image\b/.test(dict)) {
    const mc = scrubMarkedContentStream(dict, outStream, redactedTokens, warnings);
    if (mc.scrubbed > 0) {
      dict = mc.dict;
      outStream = mc.streamData;
      counters.scrubbedAltCount += mc.scrubbed;
      counters.changed = true;
    }
  }
  return {
    objectNumber: obj.objectNumber,
    generationNumber: obj.generationNumber,
    dict,
    streamData: outStream,
  };
}

function assertNoRemainingThumbEntries(bytes: Uint8Array): void {
  for (const obj of parseIndirectObjects(bytes)) {
    const sp = splitObjectStream(obj.bodyBytes);
    const dict = decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes);
    if (hasPdfDictKeyEntry(dict, "/Thumb")) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Page thumbnail (/Thumb) remained in object ${obj.objectNumber} after redaction cleanup.`,
      );
    }
  }
}

/**
 * Scrubs non-body PDF side copies (`/Thumb`, `/PieceInfo`, matching `/Alt`/`/ActualText`/`/E`),
 * marked-content properties inside plain or `/FlateDecode` content streams, drops unreachable
 * orphans, flags matching bookmarks/Info, and reports location-specific warnings (#860, #966).
 */
export function scrubRedactedSideCopies(
  pdfBytes: Uint8Array,
  redactedTokens: readonly string[],
): RedactionSideCopyResult {
  const empty: RedactionSideCopyResult = {
    bytes: pdfBytes,
    warnings: [],
    scrubbedThumbCount: 0,
    scrubbedPieceInfoCount: 0,
    scrubbedAltCount: 0,
  };
  if (isPdfEncryptedOrUnknown(pdfBytes))
    return {
      ...empty,
      warnings: ["Encrypted or unparseable PDF detected; side-copy scrub skipped."],
    };
  if (
    (hasPdfByteToken(pdfBytes, "/ObjStm") || hasPdfByteToken(pdfBytes, "/XRef")) &&
    hasCompressedObjectOrXrefStream(decodeLatin1Fast(pdfBytes))
  )
    return {
      ...empty,
      warnings: ["Compressed /ObjStm PDF detected; side-copy metadata scrub skipped."],
    };
  const tail = decodeTrailerTail(pdfBytes);
  const rootMatch = /\/Root\s+(\d+)\s+\d+\s+R\b/.exec(tail);
  const infoMatch = /\/Info\s+(\d+)\s+\d+\s+R\b/.exec(tail);
  if (!rootMatch?.[1]) return empty;
  const rootObjNum = Number.parseInt(rootMatch[1], 10);
  const infoObjNum = infoMatch?.[1] ? Number.parseInt(infoMatch[1], 10) : 0;

  const warnings: string[] = [];
  const counters: ScrubCounters = {
    scrubbedThumbCount: 0,
    scrubbedPieceInfoCount: 0,
    scrubbedAltCount: 0,
    changed: false,
  };
  const processed = parseIndirectObjects(pdfBytes).map((obj) =>
    scrubSingleIndirectObject(obj, infoObjNum, redactedTokens, warnings, counters),
  );

  const roots = infoObjNum > 0 ? [rootObjNum, infoObjNum] : [rootObjNum];
  const reachable = counters.changed
    ? filterReachableSanitizedObjects(processed, roots)
    : processed;
  const finalBytes = counters.changed
    ? rebuildPdfFromEntries(reachable, rootObjNum, infoObjNum)
    : pdfBytes;
  assertNoRemainingThumbEntries(finalBytes);
  if (counters.scrubbedAltCount > 0) {
    warnings.push(
      `Scrubbed ${counters.scrubbedAltCount} accessibility Alt/ActualText metadata entr${counters.scrubbedAltCount === 1 ? "y" : "ies"} matching redacted text.`,
    );
  }
  for (const token of redactedTokens) {
    if (token.length >= 3 && hasPdfByteToken(finalBytes, token)) {
      warnings.push(`Residual redacted text "${token}" detected in saved PDF bytes.`);
    }
  }
  return {
    bytes: finalBytes,
    warnings: [...new Set(warnings)],
    scrubbedThumbCount: counters.scrubbedThumbCount,
    scrubbedPieceInfoCount: counters.scrubbedPieceInfoCount,
    scrubbedAltCount: counters.scrubbedAltCount,
  };
}

import { VellumError } from "../errors.js";
import { formatClassicXref, xrefReference } from "../pdf-classic-xref.js";
import { concatBytes } from "../pdf-crypto.js";
import {
  hasPdfDictKeyEntry,
  scanPdfDictEntries,
  stripBalancedPdfDictEntry,
} from "../pdf-dict-strip.js";
import {
  hasPdfByteToken,
  isPdfEncryptedOrUnknown,
  type ParsedIndirectObject,
  parseIndirectObjects,
  splitObjectStream,
} from "../pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../pdf-raw-latin1.js";
import { filterReachableSanitizedObjects } from "../pdf-sanitize-verify.js";
import {
  BOOKMARK_REMAINING_WARNING,
  CLEARED_INFO_WARNING,
  CLEARED_XMP_WARNING,
  collectInfoBlankIds,
  collectMetadataSets,
  type MetadataScrubCounters,
  outlineMatchesTokens,
  PRESERVED_METADATA_WARNING,
} from "./pdf-redact-meta-scrub.js";
import { unpackPdfForRedactionScrub } from "./pdf-redact-unpack.js";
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

interface PdfEntry {
  objectNumber: number;
  generationNumber: number;
  dict: string;
  streamData: Uint8Array | null;
}

function appendObjectBytes(chunks: Uint8Array[], e: PdfEntry): number {
  const finalDict =
    e.streamData !== null
      ? stripBalancedPdfDictEntry(e.dict, "/Length").text.replace(
          />>\s*$/,
          ` /Length ${e.streamData.byteLength} >>`,
        )
      : e.dict;
  const head = encodeRawLatin1(`${e.objectNumber} ${e.generationNumber} obj\n${finalDict}`);
  chunks.push(head);
  if (e.streamData === null) {
    const end = encodeRawLatin1("\nendobj\n");
    chunks.push(end);
    return head.byteLength + end.byteLength;
  }
  const sHead = encodeRawLatin1("\nstream\n");
  const sTail = encodeRawLatin1("\nendstream\nendobj\n");
  chunks.push(sHead, e.streamData, sTail);
  return head.byteLength + sHead.byteLength + e.streamData.byteLength + sTail.byteLength;
}

function rebuildPdfFromEntries(
  processed: readonly PdfEntry[],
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
    cursor += appendObjectBytes(chunks, entry);
  }
  const xref = formatClassicXref(offsets, generations);
  const rootRef = xrefReference(rootObjNum, generations);
  const infoEntry = infoObjNum > 0 ? ` /Info ${xrefReference(infoObjNum, generations)}` : "";
  chunks.push(
    encodeRawLatin1(
      `${xref}trailer\n<< /Size ${maxId + 1} /Root ${rootRef}${infoEntry} >>\nstartxref\n${cursor}\n%%EOF\n`,
    ),
  );
  return concatBytes(chunks);
}

function stripSideCopyKeys(dict: string, counters: MetadataScrubCounters): string {
  let out = dict;
  for (const [key, field] of [
    ["/Thumb", "scrubbedThumbCount"],
    ["/PieceInfo", "scrubbedPieceInfoCount"],
  ] as const) {
    const res = stripBalancedPdfDictEntry(out, key);
    if (res.removed > 0) {
      out = res.text;
      counters[field] += res.removed;
      counters.changed = true;
    }
  }
  return out;
}

interface ScrubEntryCtx {
  infoObjNum: number;
  preserveMetadata: boolean;
  outlineIds: ReadonlySet<number>;
  xmpIds: ReadonlySet<number>;
  rawById: ReadonlyMap<number, string>;
  refCounts: ReadonlyMap<number, number>;
  blankObjIds: Set<number>;
  warnings: string[];
  counters: MetadataScrubCounters;
  flags: { clearedInfo: boolean; clearedXmp: boolean; bookmarkWarning: boolean };
}

function scrubEntryMetadataAndBookmarks(
  objNum: number,
  dictIn: string,
  streamIn: Uint8Array | null,
  tokens: readonly string[],
  ctx: ScrubEntryCtx,
): { dict: string; streamData: Uint8Array | null } {
  let dict = dictIn;
  let streamData = streamIn;
  if (!ctx.preserveMetadata) {
    if (objNum === ctx.infoObjNum && scanPdfDictEntries(dict).length > 0) {
      collectInfoBlankIds(dict, ctx.rawById, ctx.refCounts, ctx.blankObjIds);
      dict = "<< >>";
      ctx.counters.changed = true;
      ctx.flags.clearedInfo = true;
    }
    const stripped = stripBalancedPdfDictEntry(dict, "/Metadata");
    if (stripped.removed > 0) {
      dict = stripped.text;
      ctx.counters.changed = true;
      ctx.flags.clearedXmp = true;
    }
    if (ctx.xmpIds.has(objNum) && (dict.trim() !== "<< >>" || streamData !== null)) {
      dict = "<< >>";
      streamData = null;
      ctx.counters.changed = true;
      ctx.flags.clearedXmp = true;
    }
  }
  if (
    tokens.length > 0 &&
    !ctx.flags.bookmarkWarning &&
    ctx.outlineIds.has(objNum) &&
    outlineMatchesTokens(dict, tokens, ctx.rawById)
  ) {
    ctx.flags.bookmarkWarning = true;
  }
  return { dict, streamData };
}

function scrubEntryAltAndStreams(
  objNum: number,
  dictIn: string,
  streamIn: Uint8Array | null,
  tokens: readonly string[],
  ctx: ScrubEntryCtx,
): { dict: string; streamData: Uint8Array | null } {
  let dict = stripSideCopyKeys(dictIn, ctx.counters);
  let streamData = streamIn;
  if (tokens.length === 0) return { dict, streamData };
  if (/\/(?:Alt|ActualText|E)\b/.test(dict)) {
    const alt = stripAltKeysIfMatching(dict, tokens, ctx.rawById);
    if (alt.removed > 0) {
      dict = alt.dict;
      ctx.counters.scrubbedAltCount += alt.removed;
      ctx.counters.changed = true;
    }
  }
  if (streamData && !ctx.xmpIds.has(objNum) && !/\/Subtype\s*\/Image\b/.test(dict)) {
    const mc = scrubMarkedContentStream(dict, streamData, tokens, ctx.warnings);
    if (mc.scrubbed > 0) {
      dict = mc.dict;
      streamData = mc.streamData;
      ctx.counters.scrubbedAltCount += mc.scrubbed;
      ctx.counters.changed = true;
    }
  }
  return { dict, streamData };
}

function scrubSingleEntry(
  obj: ParsedIndirectObject,
  tokens: readonly string[],
  ctx: ScrubEntryCtx,
): PdfEntry {
  const sp = splitObjectStream(obj.bodyBytes);
  const meta = scrubEntryMetadataAndBookmarks(
    obj.objectNumber,
    decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes),
    sp ? obj.bodyBytes.subarray(sp.dataStart, sp.dataEnd) : null,
    tokens,
    ctx,
  );
  const cleaned = scrubEntryAltAndStreams(
    obj.objectNumber,
    meta.dict,
    meta.streamData,
    tokens,
    ctx,
  );
  return {
    objectNumber: obj.objectNumber,
    generationNumber: obj.generationNumber,
    dict: cleaned.dict,
    streamData: cleaned.streamData,
  };
}

function assertNoThumbRemaining(finalBytes: Uint8Array): void {
  for (const obj of parseIndirectObjects(finalBytes)) {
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

function collectRawStringsById(objects: readonly ParsedIndirectObject[]): Map<number, string> {
  const rawById = new Map<number, string>();
  for (const obj of objects) {
    if (!splitObjectStream(obj.bodyBytes)) {
      rawById.set(obj.objectNumber, decodeRawLatin1(obj.bodyBytes).trim());
    }
  }
  return rawById;
}

function pushMetaFlagsWarnings(
  warnings: string[],
  flags: { clearedInfo: boolean; clearedXmp: boolean; bookmarkWarning: boolean },
): void {
  if (flags.clearedInfo) warnings.push(CLEARED_INFO_WARNING);
  if (flags.clearedXmp) warnings.push(CLEARED_XMP_WARNING);
  if (flags.bookmarkWarning) warnings.push(BOOKMARK_REMAINING_WARNING);
}

function finalizeWarnings(
  finalBytes: Uint8Array,
  redactedTokens: readonly string[],
  warnings: string[],
  scrubbedAltCount: number,
): string[] {
  if (scrubbedAltCount > 0) {
    warnings.push(
      `Scrubbed ${scrubbedAltCount} accessibility Alt/ActualText metadata entr${scrubbedAltCount === 1 ? "y" : "ies"} matching redacted text.`,
    );
  }
  if (redactedTokens.some((token) => token.length >= 3 && hasPdfByteToken(finalBytes, token))) {
    warnings.push("Residual redacted bytes detected in non-body PDF structures.");
  }
  return [...new Set(warnings)];
}

/**
 * Scrubs non-body PDF side copies (unconditionally clearing `/Info` & XMP `/Metadata` unless
 * `preserveMetadata` is true; warning without mutating `/Outlines`; stripping `/Thumb`,
 * `/PieceInfo`, matching `/Alt`/`/ActualText`/`/E`, and marked-content properties) (#860, #966, #3957, #3965).
 */
export function scrubRedactedSideCopies(
  pdfBytes: Uint8Array,
  redactedTokens: readonly string[],
  options?: { preserveMetadata?: boolean },
): RedactionSideCopyResult {
  const preserveMetadata = options?.preserveMetadata === true;
  const empty: RedactionSideCopyResult = {
    bytes: pdfBytes,
    warnings: [],
    scrubbedThumbCount: 0,
    scrubbedPieceInfoCount: 0,
    scrubbedAltCount: 0,
  };
  if (isPdfEncryptedOrUnknown(pdfBytes)) {
    return {
      ...empty,
      warnings: ["Encrypted or unparseable PDF detected; side-copy scrub skipped."],
    };
  }
  const unpacked = unpackPdfForRedactionScrub(pdfBytes, "side-copy metadata scrub", false);
  const { rootObjNum, infoObjNum, wasCompressed } = unpacked;
  if (!rootObjNum) return empty;
  const { outlineIds, xmpIds, refCounts } = collectMetadataSets(
    unpacked.objects,
    rootObjNum,
    infoObjNum,
  );
  const warnings: string[] = preserveMetadata ? [PRESERVED_METADATA_WARNING] : [];
  const counters: MetadataScrubCounters = {
    scrubbedThumbCount: 0,
    scrubbedPieceInfoCount: 0,
    scrubbedAltCount: 0,
    changed: false,
  };
  const blankObjIds = new Set<number>();
  const flags = { clearedInfo: false, clearedXmp: false, bookmarkWarning: false };
  const ctx: ScrubEntryCtx = {
    infoObjNum,
    preserveMetadata,
    outlineIds,
    xmpIds: preserveMetadata ? new Set<number>() : xmpIds,
    rawById: collectRawStringsById(unpacked.objects),
    refCounts,
    blankObjIds,
    warnings,
    counters,
    flags,
  };
  const processed = unpacked.objects.map((obj) => scrubSingleEntry(obj, redactedTokens, ctx));
  for (const p of processed) {
    if (blankObjIds.has(p.objectNumber)) p.dict = "()";
  }
  pushMetaFlagsWarnings(warnings, flags);
  const roots = infoObjNum > 0 ? [rootObjNum, infoObjNum] : [rootObjNum];
  const shouldRebuild = counters.changed || wasCompressed;
  const reachable = shouldRebuild ? filterReachableSanitizedObjects(processed, roots) : processed;
  const finalBytes = shouldRebuild
    ? rebuildPdfFromEntries(reachable, rootObjNum, infoObjNum)
    : pdfBytes;
  assertNoThumbRemaining(finalBytes);
  return {
    bytes: finalBytes,
    warnings: finalizeWarnings(finalBytes, redactedTokens, warnings, counters.scrubbedAltCount),
    scrubbedThumbCount: counters.scrubbedThumbCount,
    scrubbedPieceInfoCount: counters.scrubbedPieceInfoCount,
    scrubbedAltCount: counters.scrubbedAltCount,
  };
}

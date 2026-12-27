import { VellumError } from "../errors.js";
import { formatClassicXref, xrefReference } from "../pdf-classic-xref.js";
import { concatBytes } from "../pdf-crypto.js";
import { hasPdfDictKeyEntry, stripBalancedPdfDictEntry } from "../pdf-dict-strip.js";
import { zlibDeflateSync } from "../pdf-flate.js";
import { zlibInflateSync } from "../pdf-flate-inflate.js";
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
import type { PdfBox } from "./pdfium-redaction.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { checkedMalloc } from "./wasm-memory.js";

const PDF_HEADER = encodeRawLatin1("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");

export interface RedactionSideCopyResult {
  bytes: Uint8Array;
  warnings: string[];
  scrubbedThumbCount: number;
  scrubbedPieceInfoCount: number;
  scrubbedAltCount: number;
}

/**
 * Extracts distinct text tokens (>= 2 chars) inside redaction boxes BEFORE page objects
 * are removed so side-copies (Alt text, bookmarks, Info, raw bytes) can be scrubbed/flagged (#860).
 */
export function extractTextInBoxes(
  pdfium: PdfiumModule,
  page: number,
  boxes: readonly PdfBox[],
): string[] {
  if (
    boxes.length === 0 ||
    typeof pdfium._FPDFText_LoadPage !== "function" ||
    typeof pdfium._FPDFText_GetCharBox !== "function"
  ) {
    return [];
  }
  const textPage = pdfium._FPDFText_LoadPage(page);
  if (!textPage) return [];
  const boxPtr = checkedMalloc(pdfium, 32, "redaction text box");
  const out = new Set<string>();
  try {
    const count = pdfium._FPDFText_CountChars(textPage);
    let current = "";
    for (let i = 0; i < count; i++) {
      const ok = pdfium._FPDFText_GetCharBox(
        textPage,
        i,
        boxPtr,
        boxPtr + 8,
        boxPtr + 16,
        boxPtr + 24,
      );
      if (!ok) continue;
      const [left, right, bottom, top] = [
        pdfium.HEAPF64[boxPtr >> 3],
        pdfium.HEAPF64[(boxPtr + 8) >> 3],
        pdfium.HEAPF64[(boxPtr + 16) >> 3],
        pdfium.HEAPF64[(boxPtr + 24) >> 3],
      ];
      if (boxes.some((b) => left < b.right && right > b.left && bottom < b.top && top > b.bottom)) {
        const ch = pdfium._FPDFText_GetUnicode(textPage, i);
        if (ch > 0) current += String.fromCharCode(ch);
      } else {
        if (current.trim().length >= 2) out.add(current.trim());
        current = "";
      }
    }
    if (current.trim().length >= 2) out.add(current.trim());
  } finally {
    pdfium._free(boxPtr);
    pdfium._FPDFText_ClosePage(textPage);
  }
  return [...out];
}

function isAsciiWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[0-9A-Za-z_]/.test(ch);
}

/**
 * Matches redacted tokens on word boundaries for ASCII/numeric tokens so redacting `"10"`
 * does not wipe `"Sales chart 2010 total"` in unrelated image Alt-text (#960).
 */
function matchesTokenWithBoundary(text: string, token: string): boolean {
  if (token.length < 2) return false;
  const lowerText = text.toLowerCase();
  const lowerToken = token.toLowerCase();
  const startIsWord = isAsciiWordChar(lowerToken[0]);
  const endIsWord = isAsciiWordChar(lowerToken[lowerToken.length - 1]);
  let from = 0;
  while (from <= lowerText.length - lowerToken.length) {
    const idx = lowerText.indexOf(lowerToken, from);
    if (idx < 0) return false;
    const prevOk = !startIsWord || !isAsciiWordChar(lowerText[idx - 1]);
    const nextOk = !endIsWord || !isAsciiWordChar(lowerText[idx + lowerToken.length]);
    if (prevOk && nextOk) return true;
    from = idx + 1;
  }
  return false;
}

function matchesAnyToken(text: string, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return false;
  return tokens.some((t) => matchesTokenWithBoundary(text, t));
}

function stripAltKeysIfMatching(
  dict: string,
  tokens: readonly string[],
): { dict: string; removed: number } {
  let out = dict;
  let removed = 0;
  for (const key of ["/Alt", "/ActualText", "/E"]) {
    const valMatch = new RegExp(`\\${key}\\s*(\\((?:\\\\.|[^\\\\)])*\\)|<[0-9A-Fa-f\\s]*>)`).exec(
      out,
    );
    if (!valMatch?.[1]) continue;
    if (tokens.length > 0 && !matchesAnyToken(valMatch[1], tokens)) continue;
    const res = stripBalancedPdfDictEntry(out, key);
    out = res.text;
    removed += res.removed;
  }
  return { dict: out, removed };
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

const MAX_REDACTION_INFLATE_BYTES = 16 * 1024 * 1024;

function scrubMarkedContentStream(
  dict: string,
  streamData: Uint8Array,
  redactedTokens: readonly string[],
  warnings: string[],
): { dict: string; streamData: Uint8Array; scrubbed: number } {
  const isFlate = /\/Filter\s*\/FlateDecode\b/.test(dict);
  const raw = isFlate ? zlibInflateSync(streamData, MAX_REDACTION_INFLATE_BYTES) : streamData;
  if (!raw) {
    if (isFlate) {
      warnings.push("Compressed content stream exceeded safety limit; manual review recommended.");
    }
    return { dict, streamData, scrubbed: 0 };
  }
  const text = decodeRawLatin1(raw);
  if (!/\/(?:Alt|ActualText)\s*\(/.test(text)) return { dict, streamData, scrubbed: 0 };
  let scrubbed = 0;
  const nextText = text.replace(
    /(\/(?:Alt|ActualText)\s*\()((?:\\.|[^\\)])*)(\))/g,
    (full, pre: string, inner: string, post: string) => {
      if (!matchesAnyToken(inner, redactedTokens)) return full;
      scrubbed += 1;
      return `${pre}${post}`;
    },
  );
  if (scrubbed === 0) return { dict, streamData, scrubbed: 0 };
  warnings.push(
    `Scrubbed ${scrubbed} marked-content Alt/ActualText entr${scrubbed === 1 ? "y" : "ies"} inside ${isFlate ? "compressed stream" : "content-stream marked content"}.`,
  );
  const encoded = encodeRawLatin1(nextText);
  return {
    dict,
    streamData: isFlate ? zlibDeflateSync(encoded) : encoded,
    scrubbed,
  };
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

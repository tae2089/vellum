import { concatBytes } from "../pdf-crypto.js";
import { stripBalancedPdfDictEntry } from "../pdf-dict-strip.js";
import {
  hasCompressedObjectOrXrefStream,
  hasPdfByteToken,
  hasTrailerEncryptBytes,
  parseIndirectObjects,
  splitObjectStream,
} from "../pdf-object-parser.js";
import {
  decodeLatin1Fast,
  decodeRawLatin1,
  decodeTrailerTail,
  encodeRawLatin1,
} from "../pdf-raw-latin1.js";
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
      const left = pdfium.HEAPF64[boxPtr >> 3];
      const right = pdfium.HEAPF64[(boxPtr + 8) >> 3];
      const bottom = pdfium.HEAPF64[(boxPtr + 16) >> 3];
      const top = pdfium.HEAPF64[(boxPtr + 24) >> 3];
      const hit = boxes.some(
        (b) => left < b.right && right > b.left && bottom < b.top && top > b.bottom,
      );
      if (hit) {
        const ch = pdfium._FPDFText_GetUnicode(textPage, i);
        if (ch > 0) current += String.fromCharCode(ch);
      } else if (current.trim().length >= 2) {
        out.add(current.trim());
        current = "";
      } else {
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
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    ch === "_"
  );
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
  let cursor = PDF_HEADER.byteLength;
  let maxId = rootObjNum;
  for (const entry of processed) {
    maxId = Math.max(maxId, entry.objectNumber);
    offsets.set(entry.objectNumber, cursor);
    cursor += appendObjectBytes(
      chunks,
      entry.objectNumber,
      entry.generationNumber,
      entry.dict,
      entry.streamData,
    );
  }
  const size = maxId + 1;
  const lines = [`xref\n0 ${size}\n0000000000 65535 f \n`];
  for (let i = 1; i < size; i++) {
    const off = offsets.get(i);
    lines.push(
      off === undefined ? "0000000000 65535 f \n" : `${String(off).padStart(10, "0")} 00000 n \n`,
    );
  }
  const infoEntry = infoObjNum > 0 ? ` /Info ${infoObjNum} 0 R` : "";
  lines.push(
    `trailer\n<< /Size ${size} /Root ${rootObjNum} 0 R${infoEntry} >>\nstartxref\n${cursor}\n%%EOF\n`,
  );
  chunks.push(encodeRawLatin1(lines.join("")));
  return concatBytes(chunks);
}

/**
 * Scrubs non-body PDF side copies (`/Thumb`, `/PieceInfo`, matching `/Alt`/`/ActualText`/`/E`),
 * flags matching bookmarks (`/Outlines` / `/Title`) and document `/Info`, and checks the rebuilt
 * output for residual redacted tokens (#860).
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
  if (hasTrailerEncryptBytes(pdfBytes)) return empty;
  if (
    (hasPdfByteToken(pdfBytes, "/ObjStm") || hasPdfByteToken(pdfBytes, "/XRef")) &&
    hasCompressedObjectOrXrefStream(decodeLatin1Fast(pdfBytes))
  ) {
    return {
      ...empty,
      warnings: ["Compressed /ObjStm PDF detected; side-copy metadata scrub skipped."],
    };
  }
  const tail = decodeTrailerTail(pdfBytes);
  const rootMatch = /\/Root\s+(\d+)\s+\d+\s+R\b/.exec(tail);
  const infoMatch = /\/Info\s+(\d+)\s+\d+\s+R\b/.exec(tail);
  if (!rootMatch?.[1]) return empty;
  const rootObjNum = Number.parseInt(rootMatch[1], 10);
  const infoObjNum = infoMatch?.[1] ? Number.parseInt(infoMatch[1], 10) : 0;

  const warnings: string[] = [];
  let scrubbedThumbCount = 0;
  let scrubbedPieceInfoCount = 0;
  let scrubbedAltCount = 0;
  let changed = false;

  const processed = parseIndirectObjects(pdfBytes).map((obj) => {
    const sp = splitObjectStream(obj.bodyBytes);
    let dict = decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes);
    const streamData = sp ? obj.bodyBytes.subarray(sp.dataStart, sp.dataEnd) : null;
    if (obj.objectNumber === infoObjNum)
      warnMatchingDict("document /Info", dict, redactedTokens, warnings);
    if (/\/Title\s*[<(]/.test(dict))
      warnMatchingDict("bookmarks (/Outlines)", dict, redactedTokens, warnings);
    const thumb = stripBalancedPdfDictEntry(dict, "/Thumb");
    if (thumb.removed > 0) {
      dict = thumb.text;
      scrubbedThumbCount += thumb.removed;
      changed = true;
    }
    const piece = stripBalancedPdfDictEntry(dict, "/PieceInfo");
    if (piece.removed > 0) {
      dict = piece.text;
      scrubbedPieceInfoCount += piece.removed;
      changed = true;
    }
    if (redactedTokens.length > 0 && /\/(?:Alt|ActualText|E)\s*[<(]/.test(dict)) {
      const alt = stripAltKeysIfMatching(dict, redactedTokens);
      if (alt.removed > 0) {
        dict = alt.dict;
        scrubbedAltCount += alt.removed;
        changed = true;
      }
    }
    return {
      objectNumber: obj.objectNumber,
      generationNumber: obj.generationNumber,
      dict,
      streamData,
    };
  });

  const finalBytes = changed ? rebuildPdfFromEntries(processed, rootObjNum, infoObjNum) : pdfBytes;
  if (scrubbedAltCount > 0) {
    warnings.push(
      `Scrubbed ${scrubbedAltCount} accessibility Alt/ActualText metadata entr${scrubbedAltCount === 1 ? "y" : "ies"} matching redacted text.`,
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
    scrubbedThumbCount,
    scrubbedPieceInfoCount,
    scrubbedAltCount,
  };
}

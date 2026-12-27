import { formatClassicXref, xrefReference } from "./pdf-classic-xref.js";
import { concatBytes } from "./pdf-crypto.js";
import { stripBalancedPdfDictEntry } from "./pdf-dict-strip.js";
import { isPdfEncryptedOrUnknown } from "./pdf-encrypt-detect.js";
import { zlibDeflateSync } from "./pdf-flate.js";
import {
  hasCompressedObjectOrXrefStream,
  hasPdfByteToken,
  parseIndirectObjects,
  splitObjectStream,
} from "./pdf-object-parser.js";
import {
  decodeLatin1Fast,
  decodeRawLatin1,
  decodeTrailerTail,
  encodeRawLatin1,
} from "./pdf-raw-latin1.js";
import {
  decodePdfStreamBytes,
  decodePdfStringFull,
  parsePdfValueTokenAt,
  replaceFilterWithFlate,
} from "./pdf-string-decode.js";

export { type DecodedPdfString, decodePdfStringFull } from "./pdf-string-decode.js";

const PDF_HEADER = encodeRawLatin1("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");

export interface AltTextScrubResult {
  bytes: Uint8Array;
  warnings: string[];
  scrubbedAltCount: number;
  unverifiableCount: number;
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
 * Matches redacted tokens with NFC normalization and ASCII word boundaries so redacting
 * `"10"` keeps `"Sales chart 2010 total"` while Korean substrings match reliably (#960, #1560).
 */
export function matchesRedactedToken(text: string, token: string): boolean {
  const normToken = token.normalize("NFC");
  if (normToken.length < 2) return false;
  const normText = text.normalize("NFC").toLowerCase();
  const lowerToken = normToken.toLowerCase();
  const startIsWord = isAsciiWordChar(lowerToken[0]);
  const endIsWord = isAsciiWordChar(lowerToken[lowerToken.length - 1]);
  let from = 0;
  while (from <= normText.length - lowerToken.length) {
    const idx = normText.indexOf(lowerToken, from);
    if (idx < 0) return false;
    const prevOk = !startIsWord || !isAsciiWordChar(normText[idx - 1]);
    const nextOk = !endIsWord || !isAsciiWordChar(normText[idx + lowerToken.length]);
    if (prevOk && nextOk) return true;
    from = idx + 1;
  }
  return false;
}

function matchesAnyRedactedToken(text: string, tokens: readonly string[]): boolean {
  return tokens.some((t) => matchesRedactedToken(text, t));
}

function scrubSingleDictAltKey(
  input: string,
  key: string,
  tokens: readonly string[],
  byObjNum: ReadonlyMap<number, string>,
  warnings: string[],
  clearedIndirectRefs: Set<number>,
): { dict: string; removed: number; unverifiable: number } {
  let out = input;
  let removed = 0;
  let unverifiable = 0;
  const keyRe = new RegExp(`(?<=[\\s<\\[\\]/])${key}(?=[\\s<\\[(])`);
  let searchFrom = 0;
  while (searchFrom < out.length) {
    const match = keyRe.exec(out.slice(searchFrom));
    if (!match) break;
    const keyStart = searchFrom + match.index;
    const valStart = keyStart + key.length;
    const parsed = parsePdfValueTokenAt(out, valStart);
    if (!parsed) {
      unverifiable += 1;
      warnings.push(`Unable to parse ${key} value encoding during alt-text scrub.`);
      searchFrom = valStart;
      continue;
    }
    const raw =
      parsed.kind === "ref" && parsed.refObjNum !== undefined
        ? (byObjNum.get(parsed.refObjNum)?.trim() ?? "")
        : parsed.raw;
    const decoded = decodePdfStringFull(raw);
    if (!decoded.ok) {
      unverifiable += 1;
      warnings.push(`Unable to decode ${key} string (${decoded.reason ?? "unknown"}).`);
      searchFrom = parsed.end;
      continue;
    }
    if (!matchesAnyRedactedToken(decoded.value, tokens)) {
      searchFrom = parsed.end;
      continue;
    }
    out = `${out.slice(0, keyStart)}${out.slice(parsed.end)}`;
    removed += 1;
    if (parsed.kind === "ref" && parsed.refObjNum !== undefined) {
      clearedIndirectRefs.add(parsed.refObjNum);
    }
    searchFrom = keyStart;
  }
  return { dict: out, removed, unverifiable };
}

function scrubDictAltEntries(
  dict: string,
  tokens: readonly string[],
  byObjNum: ReadonlyMap<number, string>,
  warnings: string[],
  clearedIndirectRefs: Set<number>,
): { dict: string; removed: number; unverifiable: number } {
  let out = dict;
  let removed = 0;
  let unverifiable = 0;
  for (const key of ["/Alt", "/ActualText", "/E"]) {
    const res = scrubSingleDictAltKey(out, key, tokens, byObjNum, warnings, clearedIndirectRefs);
    out = res.dict;
    removed += res.removed;
    unverifiable += res.unverifiable;
  }
  return { dict: out, removed, unverifiable };
}

function scrubMarkedContentStream(
  dict: string,
  streamData: Uint8Array,
  tokens: readonly string[],
  warnings: string[],
): { dict: string; streamData: Uint8Array; scrubbed: number; unverifiable: number } {
  const decodedStream = decodePdfStreamBytes(dict, streamData);
  if (!decodedStream.ok) {
    warnings.push(
      `Unable to inspect compressed stream for alt-text (${decodedStream.reason}); manual review recommended.`,
    );
    return { dict, streamData, scrubbed: 0, unverifiable: 1 };
  }
  const text = decodeRawLatin1(decodedStream.data);
  if (!/\/(?:Alt|ActualText)\s*[<(]/.test(text)) {
    return { dict, streamData, scrubbed: 0, unverifiable: 0 };
  }
  const keyRe = /\/(Alt|ActualText)(?=[\s<(])/g;
  let scrubbed = 0;
  let unverifiable = 0;
  let out = "";
  let cursor = 0;
  let match = keyRe.exec(text);
  while (match !== null) {
    const keyEnd = match.index + match[0].length;
    const parsed = parsePdfValueTokenAt(text, keyEnd);
    if (!parsed || parsed.kind === "ref") {
      unverifiable += 1;
      warnings.push("Unable to parse marked-content Alt/ActualText string.");
      match = keyRe.exec(text);
      continue;
    }
    const decoded = decodePdfStringFull(parsed.raw);
    if (!decoded.ok) {
      unverifiable += 1;
      warnings.push(`Unable to decode marked-content Alt/ActualText (${decoded.reason}).`);
      match = keyRe.exec(text);
      continue;
    }
    if (matchesAnyRedactedToken(decoded.value, tokens)) {
      out += `${text.slice(cursor, keyEnd)} ()`;
      cursor = parsed.end;
      scrubbed += 1;
    }
    keyRe.lastIndex = parsed.end;
    match = keyRe.exec(text);
  }
  if (scrubbed === 0) return { dict, streamData, scrubbed: 0, unverifiable };
  out += text.slice(cursor);
  const encoded = encodeRawLatin1(out);
  const nextDict = decodedStream.compressed ? replaceFilterWithFlate(dict) : dict;
  const nextData = decodedStream.compressed ? zlibDeflateSync(encoded) : encoded;
  return { dict: nextDict, streamData: nextData, scrubbed, unverifiable };
}

function appendObject(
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

function rebuildPdf(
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
    cursor += appendObject(chunks, e.objectNumber, e.generationNumber, e.dict, e.streamData);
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

/**
 * Scrubs `/Alt`, `/ActualText`, and `/E` entries across dictionaries, indirect string objects,
 * and plain/compressed marked-content streams by decoding PDF string encodings before matching (#1560).
 * Preserves unrelated alt text (#960) and reports unverifiable entries explicitly.
 */
export function scrubAltTextMetadata(
  pdfBytes: Uint8Array,
  redactedTokens: readonly string[],
): AltTextScrubResult {
  const empty: AltTextScrubResult = {
    bytes: pdfBytes,
    warnings: [],
    scrubbedAltCount: 0,
    unverifiableCount: 0,
  };
  if (redactedTokens.length === 0) return empty;
  if (isPdfEncryptedOrUnknown(pdfBytes)) {
    return {
      ...empty,
      warnings: ["Cannot scrub alt text: PDF is encrypted or encryption state is unknown."],
      unverifiableCount: 1,
    };
  }
  if (
    (hasPdfByteToken(pdfBytes, "/ObjStm") || hasPdfByteToken(pdfBytes, "/XRef")) &&
    hasCompressedObjectOrXrefStream(decodeLatin1Fast(pdfBytes))
  ) {
    return {
      ...empty,
      warnings: ["Compressed /ObjStm PDF detected; alt-text scrub could not be verified."],
      unverifiableCount: 1,
    };
  }
  const tail = decodeTrailerTail(pdfBytes);
  const rootMatch = /\/Root\s+(\d+)\s+\d+\s+R\b/.exec(tail);
  const infoMatch = /\/Info\s+(\d+)\s+\d+\s+R\b/.exec(tail);
  if (!rootMatch?.[1]) return empty;
  const rootObjNum = Number.parseInt(rootMatch[1], 10);
  const infoObjNum = infoMatch?.[1] ? Number.parseInt(infoMatch[1], 10) : 0;

  const objects = parseIndirectObjects(pdfBytes);
  const byObjNum = new Map<number, string>();
  for (const obj of objects) {
    const sp = splitObjectStream(obj.bodyBytes);
    byObjNum.set(
      obj.objectNumber,
      decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes),
    );
  }

  const warnings: string[] = [];
  const clearedIndirectRefs = new Set<number>();
  let scrubbedAltCount = 0;
  let unverifiableCount = 0;
  let changed = false;

  const processed = objects.map((obj) => {
    const sp = splitObjectStream(obj.bodyBytes);
    let dict = decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes);
    let streamData = sp ? obj.bodyBytes.subarray(sp.dataStart, sp.dataEnd) : null;
    if (/\/(?:Alt|ActualText|E)\b/.test(dict)) {
      const res = scrubDictAltEntries(
        dict,
        redactedTokens,
        byObjNum,
        warnings,
        clearedIndirectRefs,
      );
      dict = res.dict;
      scrubbedAltCount += res.removed;
      unverifiableCount += res.unverifiable;
      if (res.removed > 0) changed = true;
    }
    if (streamData && !/\/Subtype\s*\/Image\b/.test(dict)) {
      const mc = scrubMarkedContentStream(dict, streamData, redactedTokens, warnings);
      dict = mc.dict;
      streamData = mc.streamData;
      scrubbedAltCount += mc.scrubbed;
      unverifiableCount += mc.unverifiable;
      if (mc.scrubbed > 0) changed = true;
    }
    return {
      objectNumber: obj.objectNumber,
      generationNumber: obj.generationNumber,
      dict,
      streamData,
    };
  });

  if (clearedIndirectRefs.size > 0) {
    for (const entry of processed) {
      if (clearedIndirectRefs.has(entry.objectNumber)) {
        entry.dict = "()";
        entry.streamData = null;
      }
    }
  }
  const bytes = changed ? rebuildPdf(processed, rootObjNum, infoObjNum) : pdfBytes;
  return {
    bytes,
    warnings: [...new Set(warnings)],
    scrubbedAltCount,
    unverifiableCount,
  };
}

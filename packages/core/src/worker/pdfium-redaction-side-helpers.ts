import { scanPdfDictEntries, stripBalancedPdfDictEntry } from "../pdf-dict-strip.js";
import { zlibDeflateSync } from "../pdf-flate.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../pdf-raw-latin1.js";
import {
  decodePdfStreamBytes,
  decodePdfStringFull,
  parsePdfValueTokenAt,
  replaceFilterWithFlate,
} from "../pdf-string-decode.js";
import { decodePdfMetadataString, findTokenSpansWithBoundary } from "./pdf-redact-text-scrub.js";
import type { PdfBox } from "./pdfium-redaction.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { checkedMalloc } from "./wasm-memory.js";

export function hasNonAscii(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) > 0x7f) return true;
  }
  return false;
}

/**
 * Extracts distinct text tokens inside redaction boxes BEFORE page objects are removed
 * (ASCII >= 2 chars, non-ASCII >= 1 char) so side-copies can be scrubbed/flagged (#860, #3946).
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
  const record = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed.length >= 2 || hasNonAscii(trimmed)) out.add(trimmed);
  };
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
        if (ch > 0) current += String.fromCodePoint(ch);
      } else {
        record(current);
        current = "";
      }
    }
    record(current);
  } finally {
    pdfium._free(boxPtr);
    pdfium._FPDFText_ClosePage(textPage);
  }
  return [...out];
}

/**
 * Matches redacted tokens on word/Hangul boundaries so redacting `"10"` or `"이산"`
 * does not wipe `"Sales chart 2010 total"` or `"이산화가스"` in unrelated metadata (#960, #3957).
 */
export function matchesTokenWithBoundary(text: string, token: string): boolean {
  return findTokenSpansWithBoundary(text, token).length > 0;
}

export function matchesAnyToken(text: string, tokens: readonly string[]): boolean {
  if (!text || tokens.length === 0) return false;
  return tokens.some((t) => matchesTokenWithBoundary(text, t));
}

const ALT_ENTRY_KEYS = new Set(["/Alt", "/ActualText", "/E"]);

function decodeSideCopyValue(raw: string, byObjNum?: ReadonlyMap<number, string>): string | null {
  const trimmed = raw.trim();
  const refMatch = /^(\d+)\s+\d+\s+R\b/.exec(trimmed);
  const resolved =
    refMatch?.[1] && byObjNum
      ? (byObjNum.get(Number.parseInt(refMatch[1], 10))?.trim() ?? "")
      : trimmed;
  if (!resolved || (!resolved.startsWith("(") && !resolved.startsWith("<"))) return null;
  const full = decodePdfStringFull(resolved);
  return full.ok ? full.value : decodePdfMetadataString(resolved);
}

export function stripAltKeysIfMatching(
  dict: string,
  tokens: readonly string[],
  byObjNum?: ReadonlyMap<number, string>,
): { dict: string; removed: number } {
  const keysToStrip = new Set<string>();
  for (const entry of scanPdfDictEntries(dict)) {
    if (!ALT_ENTRY_KEYS.has(entry.decodedKey)) continue;
    const rawVal = dict.slice(entry.valueStart, entry.valueEnd);
    const decoded = decodeSideCopyValue(rawVal, byObjNum);
    if (decoded === null) continue;
    if (
      tokens.length > 0 &&
      !matchesAnyToken(decoded, tokens) &&
      !matchesAnyToken(rawVal, tokens)
    ) {
      continue;
    }
    keysToStrip.add(entry.decodedKey);
  }
  let out = dict;
  let removed = 0;
  for (const key of keysToStrip) {
    const res = stripBalancedPdfDictEntry(out, key);
    out = res.text;
    removed += res.removed;
  }
  return { dict: out, removed };
}

function scrubMarkedContentTokens(
  text: string,
  redactedTokens: readonly string[],
): { text: string; scrubbed: number } {
  const keyRe = /\/(?:Alt|ActualText)(?=[\s<(])/g;
  let scrubbed = 0;
  let out = "";
  let cursor = 0;
  for (let match = keyRe.exec(text); match !== null; match = keyRe.exec(text)) {
    const keyEnd = match.index + match[0].length;
    const parsed = parsePdfValueTokenAt(text, keyEnd);
    if (!parsed || parsed.kind === "ref") continue;
    const decoded = decodePdfStringFull(parsed.raw);
    const valueText = decoded.ok ? decoded.value : decodePdfMetadataString(parsed.raw);
    if (matchesAnyToken(valueText, redactedTokens) || matchesAnyToken(parsed.raw, redactedTokens)) {
      out += `${text.slice(cursor, keyEnd)} ${parsed.kind === "hex" ? "<>" : "()"}`;
      cursor = parsed.end;
      scrubbed += 1;
    }
    keyRe.lastIndex = parsed.end;
  }
  return { text: scrubbed > 0 ? out + text.slice(cursor) : text, scrubbed };
}

export function scrubMarkedContentStream(
  dict: string,
  streamData: Uint8Array,
  redactedTokens: readonly string[],
  warnings: string[],
): { dict: string; streamData: Uint8Array; scrubbed: number } {
  const decodedStream = decodePdfStreamBytes(dict, streamData);
  if (!decodedStream.ok) {
    warnings.push(
      `Unable to inspect compressed stream for alt-text (${decodedStream.reason}); manual review recommended.`,
    );
    return { dict, streamData, scrubbed: 0 };
  }
  const text = decodeRawLatin1(decodedStream.data);
  if (!/\/(?:Alt|ActualText)\s*[(<]/.test(text)) return { dict, streamData, scrubbed: 0 };
  const result = scrubMarkedContentTokens(text, redactedTokens);
  if (result.scrubbed === 0) return { dict, streamData, scrubbed: 0 };
  const label = decodedStream.compressed ? "compressed stream" : "content-stream marked content";
  warnings.push(
    `Scrubbed ${result.scrubbed} marked-content Alt/ActualText entr${result.scrubbed === 1 ? "y" : "ies"} inside ${label}.`,
  );
  const encoded = encodeRawLatin1(result.text);
  return {
    dict: decodedStream.compressed ? replaceFilterWithFlate(dict) : dict,
    streamData: decodedStream.compressed ? zlibDeflateSync(encoded) : encoded,
    scrubbed: result.scrubbed,
  };
}

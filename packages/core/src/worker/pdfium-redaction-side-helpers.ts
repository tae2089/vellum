import { stripBalancedPdfDictEntry } from "../pdf-dict-strip.js";
import { zlibDeflateSync } from "../pdf-flate.js";
import { zlibInflateSync } from "../pdf-flate-inflate.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../pdf-raw-latin1.js";
import { decodePdfTextValue } from "./pdf-type3-stream-tokenizer.js";
import type { PdfBox } from "./pdfium-redaction.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { checkedMalloc } from "./wasm-memory.js";

const MAX_REDACTION_INFLATE_BYTES = 16 * 1024 * 1024;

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

function isAsciiWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[0-9A-Za-z_]/.test(ch);
}

/**
 * Matches redacted tokens on word boundaries for ASCII/numeric tokens so redacting `"10"`
 * does not wipe `"Sales chart 2010 total"` in unrelated image Alt-text (#960).
 */
export function matchesTokenWithBoundary(text: string, token: string): boolean {
  const isNonAscii = hasNonAscii(token);
  if (token.length < (isNonAscii ? 1 : 2)) return false;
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

export function matchesAnyToken(text: string, tokens: readonly string[]): boolean {
  if (!text || tokens.length === 0) return false;
  return tokens.some((t) => matchesTokenWithBoundary(text, t));
}

export function stripAltKeysIfMatching(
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
    const decoded = decodePdfTextValue(valMatch[1]);
    if (
      tokens.length > 0 &&
      !matchesAnyToken(decoded, tokens) &&
      !matchesAnyToken(valMatch[1], tokens)
    ) {
      continue;
    }
    const res = stripBalancedPdfDictEntry(out, key);
    out = res.text;
    removed += res.removed;
  }
  return { dict: out, removed };
}

export function scrubMarkedContentStream(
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
  if (!/\/(?:Alt|ActualText)\s*[(<]/.test(text)) return { dict, streamData, scrubbed: 0 };
  let scrubbed = 0;
  const nextText = text.replace(
    /(\/(?:Alt|ActualText)\s*)(\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>)/g,
    (full, pre: string, val: string) => {
      const decoded = decodePdfTextValue(val);
      if (!matchesAnyToken(decoded, redactedTokens) && !matchesAnyToken(val, redactedTokens)) {
        return full;
      }
      scrubbed += 1;
      return `${pre}${val.startsWith("<") ? "<>" : "()"}`;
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

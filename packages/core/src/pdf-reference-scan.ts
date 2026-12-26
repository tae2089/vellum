import { isPdfWhitespace } from "./pdf-object-bounds.js";
import { stripPdfComments } from "./pdf-page-tree-parse.js";

interface IntegerToken {
  value: number;
  start: number;
  end: number;
}

interface PdfReference {
  objectNumber: number;
  generationNumber: number;
  start: number;
  numberEnd: number;
  end: number;
}

const DELIMITERS = "()<>[]{}/%";

function tokenEnd(text: ArrayLike<string>, start: number): number {
  let i = start;
  while (i < text.length) {
    const ch = text[i];
    if (isPdfWhitespace(ch.charCodeAt(0)) || DELIMITERS.includes(ch)) break;
    i++;
  }
  return i;
}

function literalEnd(text: ArrayLike<string>, start: number): number {
  let depth = 1;
  let i = start + 1;
  while (i < text.length && depth) {
    const ch = text[i++];
    if (ch === "\\") i++;
    else if (ch === "(") depth++;
    else if (ch === ")") depth--;
  }
  return i;
}

function skipTrivia(text: ArrayLike<string>, i: number): number {
  while (i < text.length) {
    if (isPdfWhitespace(text[i].charCodeAt(0))) i++;
    else if (text[i] === "%") {
      while (i < text.length && text[i] !== "\n" && text[i] !== "\r") i++;
    } else break;
  }
  return i;
}

function skipDelimiter(text: ArrayLike<string>, i: number): number {
  if (text[i] === "(") return literalEnd(text, i);
  if (text[i] === "/") return tokenEnd(text, i + 1);
  if (text[i] !== "<") return i + 1;
  if (text[i + 1] === "<") return i + 2;
  i++;
  while (i < text.length && text[i] !== ">") i++;
  return i + 1;
}

function integer(text: ArrayLike<string>, start: number, end: number): IntegerToken | undefined {
  if (end - start > 10) return;
  let value = 0;
  for (let i = start; i < end; i++) {
    const digit = text[i].charCodeAt(0) - 48;
    if (digit < 0 || digit > 9) return;
    value = value * 10 + digit;
  }
  if (value <= 2_147_483_647) return { value, start, end };
}

/**
 * Scan a PDF dictionary or array, excluding stream data. Keep only the two
 * preceding integer tokens. A long token is skipped as a whole, never retried
 * at each digit. Comments separate tokens just like PDF whitespace.
 */
export function* scanPdfReferences(text: ArrayLike<string>): Generator<PdfReference> {
  let first: IntegerToken | undefined;
  let last: IntegerToken | undefined;
  for (let i = skipTrivia(text, 0); i < text.length; i = skipTrivia(text, i)) {
    const ch = text[i];
    if (DELIMITERS.includes(ch)) {
      i = skipDelimiter(text, i);
    } else {
      const start = i;
      i = tokenEnd(text, i);
      if (ch >= "0" && ch <= "9") {
        first = last;
        last = integer(text, start, i);
        continue;
      }
      if (
        ch === "R" &&
        i === start + 1 &&
        first?.value &&
        last &&
        last.end - last.start <= 5 &&
        last.value <= 65_535
      ) {
        yield {
          objectNumber: first.value,
          generationNumber: last.value,
          start: first.start,
          numberEnd: first.end,
          end: i,
        };
      }
    }
    first = undefined;
    last = undefined;
  }
}

export function pdfReferenceNumbers(text: string): number[] {
  return Array.from(scanPdfReferences(text), (ref) => ref.objectNumber);
}

export function pdfReferenceStrings(text: string): string[] {
  return Array.from(scanPdfReferences(text), ({ start, end }) => text.slice(start, end));
}

/** Key strings and references alternate in XFA packet and name tree arrays. */
export function* pdfReferencePairs(text: string) {
  let offset = 0;
  for (const { start, end, objectNumber } of scanPdfReferences(text)) {
    const raw = stripPdfComments(text.slice(offset, start));
    let left = 0;
    let right = raw.length;
    while (left < right && isPdfWhitespace(raw.charCodeAt(left))) left++;
    while (right > left && isPdfWhitespace(raw.charCodeAt(right - 1))) right--;
    const key = raw.slice(left, right);
    yield { key, objectNumber };
    offset = end;
  }
}

/** A resource dictionary may also contain direct values between indirect entries. */
export function* pdfResourceReferences(text: string) {
  for (const { key, objectNumber } of pdfReferencePairs(text)) {
    const name = /\/([A-Za-z0-9._+-]+)$/.exec(key)?.[1];
    if (name) yield { name, objectNumber };
  }
}

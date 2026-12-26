import { VellumError } from "./errors.js";
import { skipPdfValue } from "./pdf-dict-strip.js";
import { isPdfWhitespace } from "./pdf-object-bounds.js";
import { checkPdfDepth } from "./pdf-traversal.js";

/** ISO 32000-1 §7.3.5. Compare bytes once, without re-tokenizing decoded
 * delimiters or changing the spelling of names in retained PDF data. */
export function pdfNameBytes(name: string) {
  return name.includes("#")
    ? name.replace(/#([0-9a-fA-F]{2})/g, (_, hex: string) =>
        String.fromCharCode(Number.parseInt(hex, 16)),
      )
    : name;
}

interface Entry {
  key: string;
  valueName: string | undefined;
  depth: number;
  start: number;
  valueStart: number;
  end: number;
}

function invalid(): never {
  throw new VellumError("PAGE_OPERATION_FAILED", "Cannot read a PDF dictionary completely.");
}

const delimiters = "()<>[]{}/%";

function skipGaps(text: string, i: number) {
  while (i < text.length) {
    if (isPdfWhitespace(text.charCodeAt(i))) i++;
    else if (text[i] === "%") {
      while (i < text.length && text[i] !== "\r" && text[i] !== "\n") i++;
    } else break;
  }
  return i;
}

function wordEnd(text: string, i: number) {
  while (i < text.length && !isPdfWhitespace(text.charCodeAt(i)) && !delimiters.includes(text[i]))
    i++;
  return i;
}

function primitiveEnd(text: string, start: number) {
  if (text[start] === "(" || text[start] === "<") return skipPdfValue(text, start);
  if (text[start] === "/") return wordEnd(text, start + 1);
  const end = wordEnd(text, start);
  if (end === start) invalid();
  if (end - start > 10 || !/^\d+$/.test(text.slice(start, end))) return end;
  const gen = skipGaps(text, end);
  const second = wordEnd(text, gen);
  if (second - gen > 5 || !/^\d+$/.test(text.slice(gen, second))) return end;
  const marker = skipGaps(text, second);
  return text[marker] === "R" && wordEnd(text, marker) === marker + 1 ? marker + 1 : end;
}

interface Edit {
  start: number;
  end: number;
  text: string;
}

/** Visit dictionary entries in dictionaries and arrays, never the stream.
 * Returning undefined keeps the entry, "" removes it and any other string
 * replaces the complete key/value pair. Outer edits subsume inner edits. */
export function rewritePdfEntries(
  text: string,
  visit: (entry: Entry) => string | undefined,
  append?: string,
): string {
  const edits: Edit[] = [];
  function valueEnd(start: number, depth: number): number {
    if (text.startsWith("<<", start)) return dictionaryEnd(start, depth);
    if (text[start] !== "[") return primitiveEnd(text, start);
    checkPdfDepth(depth);
    let i = skipGaps(text, start + 1);
    while (i < text.length && text[i] !== "]") i = skipGaps(text, valueEnd(i, depth + 1));
    if (i >= text.length) invalid();
    return i + 1;
  }
  function dictionaryEnd(open: number, depth: number) {
    checkPdfDepth(depth);
    let start = skipGaps(text, open + 2);
    while (!text.startsWith(">>", start)) {
      if (text[start] !== "/") invalid();
      const keyEnd = wordEnd(text, start + 1);
      const key = pdfNameBytes(text.slice(start + 1, keyEnd));
      const valueStart = skipGaps(text, keyEnd);
      const index = edits.length;
      const end = valueEnd(valueStart, depth + 1);
      if (end > text.length) invalid();
      const valueName =
        text[valueStart] === "/" ? pdfNameBytes(text.slice(valueStart + 1, end)) : undefined;
      const replacement = visit({ key, valueName, start, valueStart, end, depth });
      if (replacement !== undefined) {
        edits.length = index;
        edits.push({ start, end, text: replacement });
      }
      start = skipGaps(text, end);
    }
    return start + 2;
  }

  const start = skipGaps(text, 0);
  if (text.startsWith("<<", start) || text[start] === "[") {
    const end = valueEnd(start, 1);
    if (append) {
      if (!text.startsWith("<<", start)) invalid();
      edits.push({ start: end - 2, end: end - 2, text: ` ${append} ` });
    }
  } else if (append) invalid();
  if (!edits.length) return text;
  let out = "";
  let cursor = 0;
  for (const edit of edits) {
    out += text.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return out + text.slice(cursor);
}

/** Top-level values only. Preserve spelling and bytes of values. */
export function namedPdfFields(text: string) {
  const fields = new Map<string, string>();
  rewritePdfEntries(text, ({ key, valueStart, end, depth }) => {
    if (depth === 1) fields.set(key, text.slice(valueStart, end));
    return undefined;
  });
  return fields;
}

export function updateStreamLength(dict: string, length: number) {
  return rewritePdfEntries(
    dict,
    ({ depth, key }) => (depth === 1 && key === "Length" ? "" : undefined),
    `/Length ${length}`,
  );
}

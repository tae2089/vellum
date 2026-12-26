import { skipPdfValue } from "./pdf-dict-strip.js";
import { pdfNameBytes } from "./pdf-name-entries.js";
import { findDictionaryEnd, type ParsedIndirectObject } from "./pdf-object-parser.js";
import { stripPdfComments } from "./pdf-page-tree-parse.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";

export type PdfObjectMap = ReadonlyMap<number, ParsedIndirectObject>;

/** Read only the dictionary, never the embedded file or other stream contents. */
export function attachmentDictionary(obj: ParsedIndirectObject): string {
  const end = findDictionaryEnd(obj.bodyBytes, 0);
  if (end < 0) return "";
  return stripPdfComments(decodeRawLatin1(obj.bodyBytes.subarray(0, end))).trim();
}

/** Top-level entries and value ranges in a comment-free dictionary. */
export function* pdfDictionaryEntries(dict: string) {
  if (!dict.startsWith("<<")) return;
  let i = 2;
  while (i < dict.length - 2) {
    while (/\s/.test(dict[i] ?? "")) i++;
    if (dict[i] !== "/") break;
    const keyEnd = skipPdfValue(dict, i);
    const name = dict.slice(i + 1, keyEnd);
    const end = skipPdfValue(dict, keyEnd);
    if (end <= keyEnd) break;
    yield { name, start: i, keyEnd, end, value: dict.slice(keyEnd, end).trim() };
    i = end;
  }
}

/** Compare decoded keys but retain the original spelling for edits. */
export function findPdfEntry(dict: string, key: string) {
  let found: { name: string; value: string } | undefined;
  for (const entry of pdfDictionaryEntries(dict)) {
    if (pdfNameBytes(entry.name) === key) found = entry;
  }
  return found;
}

/** A Filespec's /F name and the /F stream inside its /EF are distinct entries. */
export function attachmentFields(dict: string): Map<string, string> {
  const fields = new Map<string, string>();
  for (const { name, value } of pdfDictionaryEntries(dict)) fields.set(name, value);
  return fields;
}

export function attachmentReference(value: string | undefined, objects: PdfObjectMap) {
  if (!value) return undefined;
  const ref = /^(\d{1,10})\s+(\d{1,5})\s+R$/.exec(value);
  if (!ref) return undefined;
  const obj = objects.get(Number(ref[1]));
  return obj?.generationNumber === Number(ref[2]) ? obj : undefined;
}

export function attachmentValue(value: string | undefined, objects: PdfObjectMap): string {
  const obj = attachmentReference(value, objects);
  if (!obj) return value ?? "";
  const dict = attachmentDictionary(obj);
  return dict || stripPdfComments(decodeRawLatin1(obj.bodyBytes)).trim();
}

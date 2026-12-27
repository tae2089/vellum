import {
  attachmentDictionary,
  attachmentReference,
  findPdfEntry,
  pdfDictionaryEntries,
} from "./pdf-attachment-values.js";
import type { PdfColorWork } from "./pdf-color-work.js";
import { pdfNameBytes } from "./pdf-name-entries.js";
import { type ParsedIndirectObject, splitObjectStream } from "./pdf-object-parser.js";
import { stripPdfComments } from "./pdf-page-tree-parse.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";
import { PdfTraversal } from "./pdf-traversal.js";

type Objects = ReadonlyMap<number, ParsedIndirectObject>;
export function drawingResourceDictionary(
  dict: string,
  objects: Objects,
  work: PdfColorWork,
  key: string,
) {
  function resolve(text: string, key: string) {
    const value = findPdfEntry(text, key)?.value;
    if (value?.startsWith("<<")) return value;
    const obj = attachmentReference(value, objects);
    if (!obj) return "";
    work.spend("resourceBytes", obj.bodyBytes.length);
    return attachmentDictionary(obj);
  }
  const parents = new PdfTraversal();
  let owner = stripPdfComments(dict).trim();
  let depth = 0;
  while (owner && !findPdfEntry(owner, "Resources")) {
    const parent = findPdfEntry(owner, "Parent")?.value;
    if (!parent || !parents.enter(parent, ++depth)) break;
    owner = resolve(owner, "Parent");
  }
  const resources = resolve(owner, "Resources");
  return resolve(resources, key);
}

export function resourceNames(dict: string, objects: Objects, work: PdfColorWork) {
  const names = new Map<string, number>();
  for (const entry of pdfDictionaryEntries(
    drawingResourceDictionary(dict, objects, work, "XObject"),
  )) {
    work.spend("steps");
    const image = attachmentReference(entry.value, objects);
    if (image) names.set(pdfNameBytes(entry.name), image.objectNumber);
  }
  return names;
}

/** Shared by placement and soft-mask analysis. Decode each drawing stream
 * within the same per-document limits. Unknown encodings are not drawn. */
export function drawingText(obj: ParsedIndirectObject, work: PdfColorWork) {
  const split = splitObjectStream(obj.bodyBytes);
  if (!split) return null;
  const dict = stripPdfComments(decodeRawLatin1(obj.bodyBytes.subarray(0, split.dictEnd))).trim();
  const filter = findPdfEntry(dict, "Filter")?.value;
  if (
    filter &&
    !/^\/(?:FlateDecode|Fl)$/.test(filter) &&
    !/^\[\s*\/(?:FlateDecode|Fl)\s*\]$/.test(filter)
  )
    return null;
  const data = obj.bodyBytes.subarray(split.dataStart, split.dataEnd);
  return work.content(data, !!filter);
}

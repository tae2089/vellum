import {
  attachmentDictionary,
  attachmentFields,
  attachmentReference,
  type PdfObjectMap,
} from "./pdf-attachment-values.js";
import { findBytesIndex, findDictionaryEnd } from "./pdf-object-parser.js";
import { stripPdfComments } from "./pdf-page-tree-parse.js";
import { decodeLatin1Fast, decodeRawLatin1 } from "./pdf-raw-latin1.js";

const trailer = new TextEncoder().encode("trailer");

function dictionaryAt(bytes: Uint8Array, start: number) {
  const end = findDictionaryEnd(bytes, start);
  if (end < 0) return undefined;
  const text = stripPdfComments(decodeRawLatin1(bytes.subarray(start, end)));
  return attachmentFields(text.trim());
}

function trailerAt(bytes: Uint8Array, offset: number) {
  const prefix = decodeLatin1Fast(bytes.subarray(offset, offset + 64));
  if (/^xref\b/.test(prefix)) {
    const index = findBytesIndex(bytes, trailer, offset + 4);
    return index < 0 ? undefined : dictionaryAt(bytes, index + trailer.length);
  }
  const header = /^\d{1,10}\s+\d{1,5}\s+obj\b/.exec(prefix);
  if (!header) return undefined;
  const dict = dictionaryAt(bytes, offset + header[0].length);
  return dict?.get("Type") === "/XRef" ? dict : undefined;
}

// A partial PDF can retain a trailer without its xref table. Only inspect
// the suffix beyond all outer objects, never a trailer in an attached PDF.
function trailingDictionary(bytes: Uint8Array, objects: PdfObjectMap) {
  let offset = 0;
  for (const { bodyBytes } of objects.values()) {
    if (bodyBytes.buffer !== bytes.buffer) continue;
    offset = Math.max(offset, bodyBytes.byteOffset - bytes.byteOffset + bodyBytes.byteLength);
  }
  const index = findBytesIndex(bytes, trailer, offset);
  return index < 0 ? undefined : dictionaryAt(bytes, index + trailer.length);
}

function catalogFields(raw: string | undefined, objects: PdfObjectMap) {
  const root = attachmentReference(raw, objects);
  if (!root) return undefined;
  const fields = attachmentFields(attachmentDictionary(root));
  return fields.get("Type") === "/Catalog" ? fields : undefined;
}

/** Follow the active trailer, including a stream or an inherited /Root. */
export function attachmentCatalog(bytes: Uint8Array, objects: PdfObjectMap) {
  const tail = decodeLatin1Fast(bytes.subarray(Math.max(0, bytes.length - 65536)));
  const start = tail.lastIndexOf("startxref");
  if (start < 0) return catalogFields(trailingDictionary(bytes, objects)?.get("Root"), objects);
  const previous = new Set<number>();
  let offset = /^startxref\s+(\d{1,10})\b/.exec(tail.slice(start))?.[1];
  while (offset !== undefined) {
    const pos = Number(offset);
    if (pos >= bytes.length || previous.has(pos)) return undefined;
    previous.add(pos);
    const dict = trailerAt(bytes, pos);
    if (!dict) return undefined;
    if (dict.has("Root")) return catalogFields(dict.get("Root"), objects);
    const prev = dict.get("Prev");
    offset = prev && /^\d{1,10}$/.test(prev) ? prev : undefined;
  }
  return undefined;
}

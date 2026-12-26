import {
  attachmentFields,
  attachmentReference,
  type PdfObjectMap,
} from "../pdf-attachment-values.js";
import { buildClassicTrailer, conversionMetadata, readClassicSource } from "../pdf-classic-xref.js";
import { concatBytes } from "../pdf-crypto.js";
import { skipPdfValue } from "../pdf-dict-strip.js";
import { findDictionaryEnd, skipSpaceOrComments } from "../pdf-object-bounds.js";
import { stripPdfComments } from "../pdf-page-tree-parse.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../pdf-raw-latin1.js";

function infoFields(bytes: Uint8Array) {
  const end = findDictionaryEnd(bytes, 0);
  if (end < 0 || skipSpaceOrComments(bytes, end) !== bytes.length) return;
  const entries = attachmentFields(
    stripPdfComments(decodeRawLatin1(bytes.subarray(0, end))).trim(),
  );
  const type = entries.get("Type");
  if (type?.startsWith("/") && type !== "/Info") return;
  return entries;
}

// Preserve the original string syntax and bytes, including escaped parentheses,
// PDFDocEncoding and UTF-16. Resolve only scalar strings in the source document.
function infoString(value: string, objects: PdfObjectMap): string | undefined {
  const ref = attachmentReference(value, objects);
  if (ref) {
    const bytes = ref.bodyBytes;
    const start = skipSpaceOrComments(bytes, 0);
    if (bytes[start] !== 0x28 && (bytes[start] !== 0x3c || bytes[start + 1] === 0x3c)) return;
    value = stripPdfComments(decodeRawLatin1(bytes.subarray(start))).trim();
  }
  if (value.startsWith("(") && value.endsWith(")") && skipPdfValue(value, 0) === value.length) {
    return value;
  }
  return /^<[\da-fA-F\s]*>$/.test(value) ? value : undefined;
}

function sourceInfo(source: Uint8Array) {
  const { fields, objects } = readClassicSource(source);
  if (fields.has("Encrypt") || !fields.has("Info")) return;
  const byId = new Map(objects.map((obj) => [obj.objectNumber, obj]));
  const info = attachmentReference(fields.get("Info"), byId);
  if (!info) return;
  const entries = infoFields(info.bodyBytes);
  if (!entries) return;
  const strings: string[] = [];
  for (const [name, value] of entries) {
    const text = infoString(value, byId);
    if (text !== undefined) strings.push(`/${name} ${text}`);
  }
  if (!strings.length) return;
  return { body: `<< ${strings.join(" ")} >>`, generation: info.generationNumber };
}

/**
 * PDFium imports pages into a new document with its own generated /Info.
 * Append only the source metadata strings after page repairs. All page objects,
 * xref offsets and document IDs continue to belong to the destination.
 */
export function restorePageInfo(result: Uint8Array, source: Uint8Array): Uint8Array {
  const metadata = sourceInfo(source);
  if (!metadata) return result;
  const { objects, fields, prevXref } = readClassicSource(result);
  if (fields.has("Encrypt") || prevXref <= 0) return result;
  const byId = new Map(objects.map((obj) => [obj.objectNumber, obj]));
  const root = attachmentReference(fields.get("Root"), byId);
  if (!root) return result;
  const existing = attachmentReference(fields.get("Info"), byId);
  if (existing && (existing === root || !infoFields(existing.bodyBytes))) return result;
  const size = Math.max(Number(fields.get("Size")) || 1, (objects.at(-1)?.objectNumber ?? 0) + 1);
  const id = existing?.objectNumber ?? size;
  const generation = existing?.generationNumber ?? metadata.generation;
  const block = encodeRawLatin1(`\n${id} ${generation} obj\n${metadata.body}\nendobj\n`);
  const trailer = buildClassicTrailer(
    new Map([[id, result.length + 1]]),
    new Map([[id, generation]]),
    result.length + block.length,
    {
      size: Math.max(size, id + 1),
      rootRef: `${root.objectNumber} ${root.generationNumber} R`,
      infoRef: `${id} ${generation} R`,
      idArray: conversionMetadata(fields, objects).idArray,
      prevXref,
    },
  );
  return concatBytes([result, block, trailer]);
}

import { VellumError } from "./errors.js";
import {
  attachmentFields,
  attachmentReference,
  pdfDictionaryEntries,
} from "./pdf-attachment-values.js";
import { PdfEditTrailerReader } from "./pdf-edit-trailer.js";
import { pdfNameBytes } from "./pdf-name-entries.js";
import { skipSpaceOrComments } from "./pdf-object-bounds.js";
import {
  hasPdfByteToken,
  type ParsedIndirectObject,
  parseIndirectObjects,
} from "./pdf-object-parser.js";
import { resolveRewriteObjects } from "./pdf-objstm.js";
import { stripPdfComments } from "./pdf-page-tree-parse.js";
import { decodeRawLatin1, decodeTrailerTail, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import { resolveRewriteLengths } from "./pdf-rewrite-length.js";

// Match PDFium's CPDF_Parser::kMaxObjectNumber. Object zero is reserved for
// the free list and /Size may be one greater than the largest in-use number.
export const MAX_PDF_OBJECT_NUMBER = 24 * 1024 * 1024;

export function assertPdfObjectNumber(value: number): void {
  if (!Number.isInteger(value) || value < 1 || value > MAX_PDF_OBJECT_NUMBER) {
    throw new VellumError(
      "PDF_OBJECT_NUMBER_OUT_OF_RANGE",
      "Cannot rewrite PDF with an unsupported object number.",
      { details: { limit: MAX_PDF_OBJECT_NUMBER } },
    );
  }
}

/** Validate original objects before removing unused entries or allocating new ones. */
export function parseRewriteObjects(
  bytes: Uint8Array,
  onSection?: (section: Uint8Array) => void,
): ParsedIndirectObject[] {
  const objects = parseIndirectObjects(bytes, onSection);
  for (const obj of objects) assertPdfObjectNumber(obj.objectNumber);
  return objects;
}

export function readClassicSource(bytes: Uint8Array) {
  const fields = new Map<string, string>();
  let ambiguousStructure = false;
  const wanted = new Set(["Size", "Root", "Info", "ID", "Encrypt"]);
  const reader = new PdfEditTrailerReader((dictionary) => {
    const entries = pdfDictionaryEntries(stripPdfComments(decodeRawLatin1(dictionary)).trim());
    const seen = new Set<string>();
    for (const { name, value } of entries) {
      const key = pdfNameBytes(name);
      if (!wanted.has(key)) continue;
      if (seen.has(key)) ambiguousStructure = true;
      seen.add(key);
      fields.set(key, value);
    }
  });
  const objects = parseRewriteObjects(bytes, (section) => {
    // Unconsumed page data between physical objects can indicate a short
    // declared length. Keep permissive readers, but do not optimize that file.
    const first = skipSpaceOrComments(section, 0);
    if (
      first < section.length &&
      !/^(?:xref|trailer|startxref)\b/.test(decodeRawLatin1(section.subarray(first, first + 10)))
    ) {
      ambiguousStructure = true;
    }
    reader.read(section);
  });
  return { objects, fields, reader, ambiguousStructure, prevXref: reader.prevXref };
}

/** Retain original revisions, IDs and the generation of /Info. Read the
 * active catalog and reserve the xref stream's own number via /Size. */
export function readIncrementalSource(bytes: Uint8Array) {
  const { objects, fields, prevXref } = readActiveSource(bytes);
  if (fields.has("Encrypt")) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Cannot edit an encrypted PDF.");
  }
  const generations = new Map<number, number>();
  let size = Number(fields.get("Size")) || 1;
  for (const obj of objects) {
    generations.set(obj.objectNumber, obj.generationNumber);
    size = Math.max(size, obj.objectNumber + 1);
  }
  const rootObjNum = Number.parseInt(fields.get("Root") ?? "1", 10);
  const rootRef = xrefReference(rootObjNum, generations);
  const trailer = { rootRef, prevXref, ...conversionMetadata(fields, objects) };
  return { objects, fields, rootObjNum, generations, size, trailer };
}

/** Full writers emit ordinary objects. Incremental writers keep the original
 * stream revision and append only their updates, pointing /Prev at its xref. */
export function readPdfForRewrite(bytes: Uint8Array) {
  const source = readActiveSource(bytes);
  if (!source.fields.has("Encrypt")) source.objects = resolveRewriteLengths(source.objects);
  return source;
}

export function readActiveSource(bytes: Uint8Array) {
  let current: ReturnType<typeof resolveRewriteObjects>;
  try {
    current = resolveRewriteObjects(bytes);
  } catch (cause) {
    if (
      cause instanceof VellumError &&
      cause.code === "PAGE_OPERATION_FAILED" &&
      hasPdfByteToken(bytes, "/ObjStm")
    ) {
      throw new VellumError(cause.code, "Cannot read the active PDF /ObjStm objects.", { cause });
    }
    throw cause;
  }
  if (!current) {
    const { objects, fields, prevXref, ambiguousStructure } = readClassicSource(bytes);
    return {
      objects,
      fields,
      prevXref,
      compressed: false,
      ambiguousStructure,
    };
  }
  const byId = new Map<number, ParsedIndirectObject>();
  for (const obj of current.objects) {
    assertPdfObjectNumber(obj.objectNumber);
    byId.set(obj.objectNumber, obj);
  }
  const fields = new Map<string, string>();
  for (const [name, value] of attachmentFields(current.trailer))
    fields.set(pdfNameBytes(name), value);
  const root = attachmentReference(fields.get("Root"), byId);
  const catalog =
    root && attachmentFields(stripPdfComments(decodeRawLatin1(root.bodyBytes)).trim());
  if (fields.has("Encrypt") || !catalog || !attachmentReference(catalog.get("Pages"), byId)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot rewrite encrypted PDF streams or a PDF without a complete page tree root.",
    );
  }
  const tail = decodeTrailerTail(bytes);
  const start = tail.lastIndexOf("startxref");
  const prevXref = Number(/startxref\s+(\d+)/.exec(tail.slice(start))?.[1]);
  if (!Number.isSafeInteger(prevXref)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Missing cross-reference offset for PDF rewrite.",
    );
  }
  return { objects: current.objects, fields, prevXref, compressed: true };
}

export function xrefReference(number: number, generations?: ReadonlyMap<number, number>): string {
  assertPdfObjectNumber(number);
  return `${number} ${generations?.get(number) ?? 0} R`;
}

/** Emit an ordered subsection per consecutive run, including the free object zero. */
export function formatClassicXref(
  offsets: ReadonlyMap<number, number>,
  generations?: ReadonlyMap<number, number>,
): string {
  const numbers = [0];
  for (const number of offsets.keys()) {
    assertPdfObjectNumber(number);
    numbers.push(number);
  }
  // Linearization writes the highest-numbered object first.
  numbers.sort((a, b) => a - b);
  const lines = ["xref\n"];
  let start = 0;
  while (start < numbers.length) {
    let end = start + 1;
    while (end < numbers.length && numbers[end] === numbers[end - 1] + 1) end++;
    lines.push(`${numbers[start]} ${end - start}\n`);
    for (let i = start; i < end; i++) {
      const number = numbers[i];
      if (number === 0) {
        lines.push("0000000000 65535 f \n");
        continue;
      }
      const offset = offsets.get(number);
      const generation = generations?.get(number) ?? 0;
      if (
        offset === undefined ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        offset > 9_999_999_999 ||
        !Number.isInteger(generation) ||
        generation < 0 ||
        generation > 65_535
      ) {
        throw new VellumError("PAGE_OPERATION_FAILED", "Invalid PDF cross-reference entry.");
      }
      lines.push(`${String(offset).padStart(10, "0")} ${String(generation).padStart(5, "0")} n \n`);
    }
    start = end;
  }
  return lines.join("");
}

export interface PdfTrailerMetadata {
  infoRef?: string;
  idArray?: string;
}

/** Keep the original indirect reference (including its generation) and the
 * complete ID byte strings. Sanitization deliberately does not use this. */
export function conversionMetadata(
  fields: ReadonlyMap<string, string>,
  objects: readonly ParsedIndirectObject[],
): PdfTrailerMetadata {
  const info = /^(\d+)\s+(\d+)\s+R$/.exec(fields.get("Info") ?? "");
  const ids = fields.get("ID");
  const metadata: PdfTrailerMetadata = {};
  if (info) {
    const id = Number(info[1]);
    const generation = Number(info[2]);
    if (objects.some((o) => o.objectNumber === id && o.generationNumber === generation)) {
      metadata.infoRef = `${id} ${generation} R`;
    }
  }
  if (ids?.startsWith("[") && ids.endsWith("]")) metadata.idArray = ids;
  return metadata;
}

interface TrailerOptions extends PdfTrailerMetadata {
  size: number;
  rootRef: string;
  prevXref?: number;
}

/** The ID can contain non-ASCII literal bytes, so write raw Latin-1. */
export function buildClassicTrailer(
  offsets: ReadonlyMap<number, number>,
  generations: ReadonlyMap<number, number> | undefined,
  start: number,
  trailer: TrailerOptions,
): Uint8Array {
  const { size, rootRef, infoRef, idArray, prevXref } = trailer;
  assertPdfObjectNumber(size - 1);
  const values = [`/Size ${size}`, `/Root ${rootRef}`];
  if (infoRef) values.push(`/Info ${infoRef}`);
  if (idArray) values.push(`/ID ${idArray}`);
  if (prevXref !== undefined && prevXref >= 0) values.push(`/Prev ${prevXref}`);
  const xref = formatClassicXref(offsets, generations);
  return encodeRawLatin1(`${xref}trailer
<< ${values.join(" ")} >>
startxref
${start}
%%EOF
`);
}

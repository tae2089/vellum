import { VellumError } from "./errors.js";
import { attachmentFields, attachmentReference } from "./pdf-attachment-values.js";
import { PdfEditTrailerReader } from "./pdf-edit-trailer.js";
import { type ParsedIndirectObject, parseIndirectObjects } from "./pdf-object-parser.js";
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

/** Full writers emit ordinary objects. Incremental writers keep the original
 * stream revision and append only their updates, pointing /Prev at its xref. */
export function readPdfForRewrite(bytes: Uint8Array) {
  const current = resolveRewriteObjects(bytes);
  if (!current) {
    const fields = new Map<string, string>();
    const reader = new PdfEditTrailerReader((dictionary) => {
      const entries = attachmentFields(stripPdfComments(decodeRawLatin1(dictionary)).trim());
      for (const key of ["Size", "Root", "Info", "ID", "Encrypt"]) {
        const value = entries.get(key);
        if (value !== undefined) fields.set(key, value);
      }
    });
    const objects = parseRewriteObjects(bytes, (section) => reader.read(section));
    return {
      objects: fields.has("Encrypt") ? objects : resolveRewriteLengths(objects),
      fields,
      prevXref: reader.prevXref,
      compressed: false,
    };
  }
  const byId = new Map<number, ParsedIndirectObject>();
  for (const obj of current.objects) {
    assertPdfObjectNumber(obj.objectNumber);
    byId.set(obj.objectNumber, obj);
  }
  const fields = attachmentFields(current.trailer);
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
  return { objects: resolveRewriteLengths(current.objects), fields, prevXref, compressed: true };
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

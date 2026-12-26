import { VellumError } from "./errors.js";
import { type ParsedIndirectObject, parseIndirectObjects } from "./pdf-object-parser.js";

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
export function parseRewriteObjects(bytes: Uint8Array): ParsedIndirectObject[] {
  const objects = parseIndirectObjects(bytes);
  for (const obj of objects) assertPdfObjectNumber(obj.objectNumber);
  return objects;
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

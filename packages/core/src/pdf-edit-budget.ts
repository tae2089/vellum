import { VellumError } from "./errors.js";
import { concatBytes } from "./pdf-crypto.js";
import { checkPdfDataLimit } from "./pdf-data-limits.js";

/**
 * Keep the copied portion of an incremental edit proportional to its input.
 * Count rewritten dictionaries (including inserted references) and copied
 * name-tree entries. New payloads, e.g. attachments and fonts, are separate.
 * Allow two copies of the source, 64 KiB for small/packed dictionaries and
 * 256 bytes of reference and dictionary overhead per inserted item or page.
 */
export class PdfEditBudget {
  private copied = 0;
  private readonly limit: number;

  constructor(sourceBytes: number, items: number) {
    this.limit = 2 * sourceBytes + 65_536 + 256 * items;
  }

  retain(value: string): void {
    checkPdfDataLimit("pdfEditCopies", this.copied + value.length, this.limit);
    this.copied += value.length;
  }
}

/** Never expose an allocation RangeError or return a partially saved file. */
export function joinPdfEdit(parts: Uint8Array[]): Uint8Array {
  try {
    return concatBytes(parts);
  } catch (cause) {
    if (!(cause instanceof RangeError)) throw cause;
    throw new VellumError("PDF_DATA_LIMIT_EXCEEDED", "Cannot allocate the edited PDF.", { cause });
  }
}

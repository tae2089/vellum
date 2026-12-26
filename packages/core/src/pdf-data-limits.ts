import { VellumError } from "./errors.js";
import { zlibInflateSync } from "./pdf-flate-inflate.js";

export const MAX_XFA_PACKETS = 256;
export const MAX_XFA_BYTES = 32 * 1024 * 1024;
export const MAX_OBJECT_STREAMS = 256;
export const MAX_OBJECT_STREAM_BYTES = 16 * 1024 * 1024;
export const MAX_OBJECTS_PER_STREAM = 8192;
export const MAX_TOTAL_OBJECT_STREAM_BYTES = 64 * 1024 * 1024;
export const MAX_TOTAL_STREAM_OBJECTS = 65_536;

export function checkPdfDataLimit(kind: string, used: number, limit: number): void {
  if (!Number.isSafeInteger(used) || used < 0 || used > limit) {
    throw new VellumError("PDF_DATA_LIMIT_EXCEEDED", "PDF data exceeds the processing limit.", {
      details: { kind, limit },
    });
  }
}

/** One counter per document read, shared across raw and compressed packets. */
export class PdfDataBudget {
  private used = 0;

  constructor(
    private readonly kind: string,
    private readonly limit: number,
  ) {}

  decode(input: Uint8Array, flate: boolean, perStream = this.limit): Uint8Array | null {
    const cap = Math.min(this.limit - this.used, perStream);
    const bytes = flate
      ? zlibInflateSync(input, cap, (decoded, exceeded) => {
          // Partial output still consumed part of the document budget.
          if (exceeded) this.check(cap + 1, perStream);
          this.used += decoded;
        })
      : input;
    if (!bytes) return null;
    this.check(bytes.byteLength, perStream);
    this.used += bytes.byteLength;
    return bytes;
  }

  private check(size: number, perStream: number): void {
    checkPdfDataLimit(this.kind, size, perStream);
    checkPdfDataLimit(this.kind, this.used + size, this.limit);
  }
}

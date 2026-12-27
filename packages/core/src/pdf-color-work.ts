import { VellumError } from "./errors.js";
import { MAX_TOTAL_IMAGE_DECODED_BYTES, zlibInflateSync } from "./pdf-flate-inflate.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";

const mib = 1024 * 1024;
export const colorLimits = {
  inputBytes: 128 * mib,
  objects: 262_144,
  streamBytes: 16 * mib,
  contentBytes: 64 * mib,
  imageBytes: MAX_TOTAL_IMAGE_DECODED_BYTES,
  resourceBytes: 64 * mib,
  steps: 2_097_152,
  events: 262_144,
} as const;
type Limit = keyof typeof colorLimits;

function exceeded(kind: Limit): never {
  throw new VellumError("PDF_COLOR_LIMIT_EXCEEDED", "PDF color processing limit exceeded.", {
    details: { kind, limit: colorLimits[kind] },
  });
}

/** Local to one public call. Count decoded bytes even for failed streams
 * and account separately for replaying a shared display list across pages. */
export class PdfColorWork {
  private readonly used = { contentBytes: 0, imageBytes: 0, resourceBytes: 0, steps: 0, events: 0 };

  check(kind: "inputBytes" | "objects", count: number) {
    if (count > colorLimits[kind]) exceeded(kind);
  }

  spend(kind: keyof PdfColorWork["used"], count = 1) {
    this.used[kind] += count;
    if (this.used[kind] > colorLimits[kind]) exceeded(kind);
  }

  content(bytes: Uint8Array, compressed: boolean): string | null {
    const remaining = colorLimits.contentBytes - this.used.contentBytes;
    const cap = Math.min(colorLimits.streamBytes, remaining);
    const raw = compressed
      ? zlibInflateSync(bytes, cap, (decoded, over) => {
          this.spend("contentBytes", decoded);
          if (over) exceeded(cap === colorLimits.streamBytes ? "streamBytes" : "contentBytes");
        })
      : bytes;
    if (!raw) return null;
    if (raw.byteLength > colorLimits.streamBytes) exceeded("streamBytes");
    this.spend("contentBytes", raw.byteLength);
    return decodeRawLatin1(raw);
  }
}

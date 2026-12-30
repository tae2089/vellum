import { sniffImageMimeType } from "./image-mime.js";
import { RANDOM_ACCESS_HEADER_BYTES, type RandomAccessSource } from "./random-access-source.js";

const ANIMATION_FLAG = 0x02;

function fourCc(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + 4));
}

/** Byte length of a GIF color table described by a packed field, or 0 when absent. */
function colorTableSize(packed: number): number {
  return packed & 0x80 ? 3 * 2 ** ((packed & 0x07) + 1) : 0;
}

type GifRead = readonly [offset: number, length: number];

// Bound additional I/O for a warning-only probe to 16 MiB of slices. An
// unfinished probe is indeterminate; only the trailer confirms no later frame.
const MAX_GIF_PROBE_SLICES = 256;

function* scanGifFrames(): Generator<GifRead, boolean | undefined, Uint8Array> {
  const header = yield [0, 13];
  if (header.length < 13 || sniffImageMimeType(header) !== "image/gif") return undefined;

  let offset = 13 + colorTableSize(header[10]);
  let seenImage = false;
  let inSubBlocks = false;
  while (true) {
    const [marker] = yield [offset, 1];
    if (marker === undefined) return undefined;
    if (inSubBlocks) {
      // Only the size byte is structural, including the zero terminator.
      offset += marker + 1;
      inSubBlocks = marker !== 0;
      continue;
    }
    switch (marker) {
      case 0x21:
        offset += 2; // Extension introducer and label.
        break;
      case 0x2c: {
        const descriptor = yield [offset, 10];
        if (descriptor.length < 10) return undefined;
        if (seenImage) return true;
        seenImage = true;
        // Skip the descriptor, local color table and LZW minimum code size.
        offset += 11 + colorTableSize(descriptor[9]);
        break;
      }
      case 0x3b:
        return false;
      default:
        return undefined;
    }
    inSubBlocks = true;
  }
}

function gifHasMultipleFrames(bytes: Uint8Array): boolean {
  const scan = scanGifFrames();
  let step = scan.next();
  while (!step.done) {
    const [offset, length] = step.value;
    step = scan.next(bytes.subarray(offset, offset + length));
  }
  return step.value === true;
}

/** Checks for a second GIF frame with at most one additional small window held at a time. */
export async function probeStreamingGifFrames(
  source: RandomAccessSource,
  checkCurrent: () => void,
): Promise<boolean | undefined> {
  const scan = scanGifFrames();
  let step = scan.next();
  let window = source.headerBytes;
  let windowStart = 0;
  let remaining = MAX_GIF_PROBE_SLICES;
  while (!step.done) {
    const [offset, length] = step.value;
    if (offset + length > source.size) return undefined;
    if (offset + length > windowStart + window.length) {
      if (remaining === 0) return undefined;
      checkCurrent();
      remaining--;
      windowStart = offset;
      try {
        window = await source.readSlice(
          offset,
          Math.min(RANDOM_ACCESS_HEADER_BYTES, source.size - offset),
        );
      } catch {
        return undefined;
      }
      if (window.length < length) return undefined;
    }
    const start = offset - windowStart;
    step = scan.next(window.subarray(start, start + length));
  }
  return step.value;
}

function webpHasMultipleFrames(bytes: Uint8Array): boolean {
  if (bytes.length < 21 || fourCc(bytes, 12) !== "VP8X" || !(bytes[20] & ANIMATION_FLAG)) {
    return false;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = Math.min(bytes.length, view.getUint32(4, true) + 8);
  let frames = 0;
  for (let offset = 12; offset + 8 <= end; ) {
    if (fourCc(bytes, offset) === "ANMF" && ++frames > 1) return true;
    const size = view.getUint32(offset + 4, true);
    offset += 8 + size + (size % 2);
  }
  return false;
}

function apngHasMultipleFrames(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = 8; offset + 12 <= bytes.length; ) {
    const type = fourCc(bytes, offset + 4);
    // An animation control chunk is only valid before the image data.
    if (type === "IDAT") return false;
    if (type === "acTL") return view.getUint32(offset + 8) > 1;
    offset += 12 + view.getUint32(offset);
  }
  return false;
}

/** Reads the container structure, without decoding, to tell whether frames follow the first. */
export function hasMultipleImageFrames(bytes: Uint8Array): boolean {
  switch (sniffImageMimeType(bytes)) {
    case "image/gif":
      return gifHasMultipleFrames(bytes);
    case "image/webp":
      return webpHasMultipleFrames(bytes);
    case "image/png":
      return apngHasMultipleFrames(bytes);
    default:
      return false;
  }
}

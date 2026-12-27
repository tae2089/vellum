import { sniffImageMimeType } from "./image-mime.js";

const ANIMATION_FLAG = 0x02;

function fourCc(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + 4));
}

/** Byte length of a GIF color table described by a packed field, or 0 when absent. */
function colorTableSize(packed: number): number {
  return packed & 0x80 ? 3 * 2 ** ((packed & 0x07) + 1) : 0;
}

/** Returns the offset after a GIF sub-block chain, including its zero terminator. */
function skipSubBlocks(bytes: Uint8Array, start: number): number {
  let offset = start;
  while (offset < bytes.length && bytes[offset] !== 0) offset += bytes[offset] + 1;
  return offset + 1;
}

function gifHasMultipleFrames(bytes: Uint8Array): boolean {
  if (bytes.length < 13) return false;
  let offset = 13 + colorTableSize(bytes[10]);
  let frames = 0;
  while (offset < bytes.length) {
    const block = bytes[offset];
    if (block === 0x21) {
      offset = skipSubBlocks(bytes, offset + 2);
    } else if (block === 0x2c && offset + 10 <= bytes.length) {
      if (++frames > 1) return true;
      // Skip the descriptor, local color table and LZW minimum code size.
      offset = skipSubBlocks(bytes, offset + 11 + colorTableSize(bytes[offset + 9]));
    } else {
      // Trailer, truncated descriptor or unknown data.
      return false;
    }
  }
  return false;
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

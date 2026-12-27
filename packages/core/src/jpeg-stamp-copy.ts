import {
  isSafeAnnotationImageDataUrl,
  MAX_ANNOTATION_IMAGE_DATA_URL_LEN,
} from "./annotation-image.js";
import { VellumError } from "./errors.js";
import { sniffImageMimeType } from "./image-mime.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";

const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const MAX_PIXELS = 16 * 1024 * 1024;
const PREFIX = "data:image/jpeg;base64,";

function failure(): VellumError {
  return new VellumError("JPEG_STAMP_COPY_FAILED", "Could not create a JPEG stamp copy.");
}

function checkedPixels(view: DataView, offset: number, length: number): number {
  if (length < 11 || view.getUint8(offset + 2) !== 8) throw failure();
  const pixels = view.getUint16(offset + 3) * view.getUint16(offset + 5);
  if (!pixels || pixels > MAX_PIXELS) throw failure();
  return pixels;
}

// Skip whole segments so a JPEG thumbnail inside APP1 is never treated as the main frame.
function* jpegHeaders(bytes: Uint8Array) {
  if (sniffImageMimeType(bytes) !== "image/jpeg") throw failure();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  while (offset + 3 < bytes.length && bytes[offset] === 0xff) {
    const start = offset;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xda) return;
    if (marker === 0xd9 || offset + 2 > bytes.length) break;
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > bytes.length) break;
    yield { marker, start, view, offset, length };
    offset += length;
  }
  throw failure();
}

// Check the encoded dimensions before allocating decoded pixels.
function framePixels(bytes: Uint8Array): number {
  for (const { marker, view, offset, length } of jpegHeaders(bytes)) {
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      return checkedPixels(view, offset, length);
    }
  }
  throw failure();
}

// WebKit can generate a fresh EXIF segment even for a blank canvas. Drop APP1
// from the encoder output, retaining color profiles and the entire scan.
function withoutApp1(bytes: Uint8Array): Uint8Array {
  let read = 0;
  let written = 0;
  for (const { marker, start, offset, length } of jpegHeaders(bytes)) {
    if (marker !== 0xe1) continue;
    bytes.copyWithin(written, read, start);
    written += start - read;
    read = offset + length;
  }
  if (!read) return bytes;
  bytes.copyWithin(written, read);
  return bytes.subarray(0, written + bytes.length - read);
}

async function encodeStamp(bitmap: ImageBitmap): Promise<string> {
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext("2d");
  if (!context) throw failure();
  context.drawImage(bitmap, 0, 0);
  const jpeg = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.94 });
  // Browsers can substitute PNG if JPEG encoding is unavailable.
  if (jpeg.type !== "image/jpeg" || jpeg.size > MAX_SOURCE_BYTES) throw failure();
  const bytes = withoutApp1(new Uint8Array(await jpeg.arrayBuffer()));
  if (PREFIX.length + 4 * Math.ceil(bytes.length / 3) > MAX_ANNOTATION_IMAGE_DATA_URL_LEN)
    throw failure();
  if (framePixels(bytes) !== bitmap.width * bitmap.height) throw failure();
  const url = PREFIX + btoa(decodeRawLatin1(bytes));
  if (!isSafeAnnotationImageDataUrl(url)) throw failure();
  return url;
}

/**
 * Opt-in browser helper for a stamp's imageDataUrl. Only oriented pixels pass to
 * the new JPEG, so visible text and backgrounds remain. Never returns the source
 * on failure. The copy is lossy and must fit the annotation data URL limit.
 */
export async function createJpegStampCopy(
  source: Blob | Uint8Array,
): Promise<{ imageDataUrl: string; width: number; height: number }> {
  let bitmap: ImageBitmap | undefined;
  try {
    const size = ArrayBuffer.isView(source) ? source.byteLength : source.size;
    if (!size || size > MAX_SOURCE_BYTES) throw failure();
    const bytes = ArrayBuffer.isView(source)
      ? new Uint8Array(source)
      : new Uint8Array(await source.arrayBuffer());
    const pixels = framePixels(bytes);
    bitmap = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }), {
      imageOrientation: "from-image",
    });
    const { width, height } = bitmap;
    if (width * height !== pixels) throw failure();
    return { imageDataUrl: await encodeStamp(bitmap), width, height };
  } catch {
    throw failure();
  } finally {
    bitmap?.close();
  }
}

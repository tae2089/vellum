import { isSafeAnnotationImageDataUrl } from "../annotation-image.js";

export type SupportedStampImageMime = "image/png" | "image/jpeg" | "image/webp";

export interface ParsedImageHeader {
  mimeType: SupportedStampImageMime;
  width: number;
  height: number;
  pixels: number;
}

export interface DecodedDataUrlPayload {
  mimeType: SupportedStampImageMime;
  bytes: Uint8Array;
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function readU16Be(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function readU16Le(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function readU24Le(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8) | ((bytes[offset + 2] ?? 0) << 16);
}

function readU32Be(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) |
      ((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0)) >>>
    0
  );
}

function readU32Le(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) |
      ((bytes[offset + 1] ?? 0) << 8) |
      ((bytes[offset + 2] ?? 0) << 16) |
      ((bytes[offset + 3] ?? 0) << 24)) >>>
    0
  );
}

function asciiEquals(bytes: Uint8Array, offset: number, text: string): boolean {
  if (offset + text.length > bytes.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

function toHeader(
  mimeType: SupportedStampImageMime,
  width: number,
  height: number,
): ParsedImageHeader | null {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    return null;
  }
  const pixels = width * height;
  if (!Number.isSafeInteger(pixels)) return null;
  return { mimeType, width, height, pixels };
}

function readPngHeader(bytes: Uint8Array): ParsedImageHeader | null {
  if (bytes.length < 24) return null;
  for (let i = 0; i < PNG_SIG.length; i++) {
    if (bytes[i] !== PNG_SIG[i]) return null;
  }
  const chunkLen = readU32Be(bytes, 8);
  if (chunkLen < 13 || !asciiEquals(bytes, 12, "IHDR")) return null;
  return toHeader("image/png", readU32Be(bytes, 16), readU32Be(bytes, 20));
}

function isJpegSofMarker(marker: number): boolean {
  return (
    (marker >= 0xc0 && marker <= 0xc3) ||
    (marker >= 0xc5 && marker <= 0xc7) ||
    (marker >= 0xc9 && marker <= 0xcb) ||
    (marker >= 0xcd && marker <= 0xcf)
  );
}

function isStandaloneJpegMarker(marker: number): boolean {
  return marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7);
}

function readJpegMarkerAt(
  bytes: Uint8Array,
  start: number,
): { marker: number; pos: number } | null {
  if (bytes[start] !== 0xff) return null;
  let pos = start;
  while (pos < bytes.length && bytes[pos] === 0xff) pos++;
  if (pos >= bytes.length) return null;
  return { marker: bytes[pos++] ?? 0, pos };
}

function readJpegSofHeader(
  bytes: Uint8Array,
  pos: number,
  segLen: number,
): ParsedImageHeader | null {
  if (segLen < 7) return null;
  return toHeader("image/jpeg", readU16Be(bytes, pos + 5), readU16Be(bytes, pos + 3));
}

function readJpegHeader(bytes: Uint8Array): ParsedImageHeader | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let pos = 2;
  while (pos < bytes.length) {
    const next = readJpegMarkerAt(bytes, pos);
    if (!next || next.marker === 0xd9 || next.marker === 0xda) return null;
    if (isStandaloneJpegMarker(next.marker)) {
      pos = next.pos;
      continue;
    }
    if (next.pos + 2 > bytes.length) return null;
    const segLen = readU16Be(bytes, next.pos);
    if (segLen < 2 || next.pos + segLen > bytes.length) return null;
    if (isJpegSofMarker(next.marker)) return readJpegSofHeader(bytes, next.pos, segLen);
    pos = next.pos + segLen;
  }
  return null;
}

function readWebpHeader(bytes: Uint8Array): ParsedImageHeader | null {
  if (bytes.length < 20 || !asciiEquals(bytes, 0, "RIFF") || !asciiEquals(bytes, 8, "WEBP")) {
    return null;
  }
  if (asciiEquals(bytes, 12, "VP8X") && bytes.length >= 30) {
    return toHeader("image/webp", readU24Le(bytes, 24) + 1, readU24Le(bytes, 27) + 1);
  }
  if (asciiEquals(bytes, 12, "VP8 ") && bytes.length >= 30) {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
    return toHeader("image/webp", readU16Le(bytes, 26) & 0x3fff, readU16Le(bytes, 28) & 0x3fff);
  }
  if (asciiEquals(bytes, 12, "VP8L") && bytes.length >= 25) {
    if (bytes[20] !== 0x2f) return null;
    const bits = readU32Le(bytes, 21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >>> 14) & 0x3fff) + 1;
    return toHeader("image/webp", width, height);
  }
  return null;
}

/**
 * Parses PNG, JPEG, or WebP dimensions directly from header bytes without decoding pixels (#1384).
 * Returns `null` if the bytes are truncated, malformed, or do not match `mimeType`.
 */
export function parseRasterImageHeader(
  bytes: Uint8Array,
  expectedMime?: SupportedStampImageMime,
): ParsedImageHeader | null {
  const png = readPngHeader(bytes);
  if (png) return !expectedMime || expectedMime === png.mimeType ? png : null;
  const jpeg = readJpegHeader(bytes);
  if (jpeg) return !expectedMime || expectedMime === jpeg.mimeType ? jpeg : null;
  const webp = readWebpHeader(bytes);
  if (webp) return !expectedMime || expectedMime === webp.mimeType ? webp : null;
  return null;
}

function decodeBase64Strict(body: string): Uint8Array | null {
  const compact = body.replace(/\s+/g, "");
  if (!compact || compact.length % 4 === 1) return null;
  try {
    const binary = atob(compact);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

/**
 * Validates and decodes a base64 `data:image/(png|jpeg|webp)` URL strictly in memory
 * (without issuing a `fetch()` call) so header dimensions can be checked before pixel decoding.
 */
export function decodeImageDataUrlPayload(url: string): DecodedDataUrlPayload | null {
  if (!isSafeAnnotationImageDataUrl(url)) return null;
  const trimmed = url.trim();
  const commaIdx = trimmed.indexOf(",");
  if (commaIdx <= 0) return null;
  const prefix = trimmed.slice(0, commaIdx + 1).toLowerCase();
  const mimeType: SupportedStampImageMime | null =
    prefix === "data:image/png;base64,"
      ? "image/png"
      : prefix === "data:image/jpeg;base64,"
        ? "image/jpeg"
        : prefix === "data:image/webp;base64,"
          ? "image/webp"
          : null;
  if (!mimeType) return null;
  const bytes = decodeBase64Strict(trimmed.slice(commaIdx + 1));
  return bytes ? { mimeType, bytes } : null;
}

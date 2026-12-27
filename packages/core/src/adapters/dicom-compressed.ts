import { VellumError } from "../errors.js";
import {
  assertCompressedFrameCountAndBounds,
  type DicomExpectedFrameBounds,
  groupEncapsulatedFragments,
  readValidatedBotOffsets,
  validateDecodedCompressedFrame,
} from "./dicom-compressed-guard.js";
import { incompleteDicomPixels } from "./dicom-pixel-error.js";

export type DicomCompressedCodec =
  "jpeg-baseline" | "jpeg-extended" | "jpeg-lossless" | "jpeg2000-lossless" | "jpeg2000";

const COMPRESSED_CODECS = new Map<string, DicomCompressedCodec>([
  ["1.2.840.10008.1.2.4.50", "jpeg-baseline"],
  ["1.2.840.10008.1.2.4.51", "jpeg-extended"],
  ["1.2.840.10008.1.2.4.70", "jpeg-lossless"],
  ["1.2.840.10008.1.2.4.90", "jpeg2000-lossless"],
  ["1.2.840.10008.1.2.4.91", "jpeg2000"],
]);

/** Returns true if the Transfer Syntax UID identifies a JPEG or JPEG 2000 compressed stream. */
export function isCompressedDicomTransferSyntax(uid: string): boolean {
  return COMPRESSED_CODECS.has(uid.trim());
}

/** Maps a compressed DICOM Transfer Syntax UID to its codec identifier, or `null`. */
export function getDicomTransferSyntaxCodec(uid: string): DicomCompressedCodec | null {
  return COMPRESSED_CODECS.get(uid.trim()) ?? null;
}

/**
 * Extracts individual compressed frame byte payloads from DICOM encapsulated pixel data,
 * reading and validating the Basic Offset Table (`FFFE,E000`), grouping multi-fragment frames
 * when BOT is empty (using JPEG SOI markers or `numberOfFrames`), and stopping at `FFFE,E0DD` (#832, #1295).
 */
export function extractEncapsulatedDicomFrames(
  pixelData: Uint8Array,
  numberOfFrames?: number,
): Uint8Array[] {
  const dv = new DataView(pixelData.buffer, pixelData.byteOffset, pixelData.byteLength);
  let cursor = 0;
  let botOffsets: number[] = [];
  let seenBot = false;
  let dataOrigin = 0;
  const fragments: Array<{ offset: number; data: Uint8Array }> = [];

  while (cursor + 8 <= pixelData.byteLength) {
    const group = dv.getUint16(cursor, true);
    const elem = dv.getUint16(cursor + 2, true);
    const length = dv.getUint32(cursor + 4, true);
    cursor += 8;
    if (group === 0xfffe && elem === 0xe0dd) break;
    if (group !== 0xfffe || elem !== 0xe000) break;
    if (cursor + length > pixelData.byteLength) throw incompleteDicomPixels();
    const end = cursor + length;
    const payload = pixelData.subarray(cursor, end);
    if (!seenBot) {
      seenBot = true;
      botOffsets = readValidatedBotOffsets(payload);
      dataOrigin = end;
    } else {
      fragments.push({ offset: cursor - 8 - dataOrigin, data: payload });
    }
    cursor = end;
  }
  return groupEncapsulatedFragments(
    fragments,
    botOffsets,
    Math.max(0, cursor - dataOrigin),
    numberOfFrames,
  );
}

export interface DecodedDicomFrame {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

export type DicomFrameDecoderFn = (
  frameBytes: Uint8Array,
  codec: DicomCompressedCodec,
) => Promise<DecodedDicomFrame>;

/**
 * Decodes a compressed DICOM frame using a supplied custom decoder or browser
 * `createImageBitmap` + `OffscreenCanvas` (for JPEG Baseline/Extended).
 */
export async function decodeCompressedDicomFrame(
  frameBytes: Uint8Array,
  codec: DicomCompressedCodec,
  customDecoder?: DicomFrameDecoderFn,
): Promise<DecodedDicomFrame> {
  if (customDecoder) return customDecoder(frameBytes, codec);
  const isBrowserJpeg =
    (codec === "jpeg-baseline" || codec === "jpeg-extended") &&
    typeof createImageBitmap === "function" &&
    typeof OffscreenCanvas === "function";
  if (!isBrowserJpeg) {
    throw new VellumError(
      "UNSUPPORTED_FORMAT",
      `Codec "${codec}" requires a custom DICOM decoder plugin in this runtime.`,
    );
  }
  const copy = new Uint8Array(frameBytes.byteLength);
  copy.set(frameBytes);
  let bitmap: ImageBitmap | null = null;
  let canvas: OffscreenCanvas | null = null;
  try {
    bitmap = await createImageBitmap(new Blob([copy], { type: "image/jpeg" }));
    canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new VellumError(
        "RENDER_FAILED",
        "Failed to acquire 2D context for DICOM frame decode.",
      );
    }
    ctx.drawImage(bitmap, 0, 0);
    const img = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    return { width: bitmap.width, height: bitmap.height, rgba: img.data };
  } finally {
    bitmap?.close();
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}

/** Decodes all encapsulated compressed DICOM frames with header/pixel-cap verification (#832, #1295). */
export async function decodeAllCompressedDicomFrames(
  frames: readonly Uint8Array[],
  codec: DicomCompressedCodec,
  customDecoder?: DicomFrameDecoderFn,
  expectedBounds?: DicomExpectedFrameBounds,
): Promise<{ width: number; height: number; rgbaFrames: Uint8ClampedArray[] }> {
  if (frames.length === 0) {
    throw incompleteDicomPixels(`Compressed DICOM (${codec}) contains no frames.`);
  }
  assertCompressedFrameCountAndBounds(frames.length, expectedBounds);
  const rgbaFrames: Uint8ClampedArray[] = [];
  let width = 0;
  let height = 0;
  let totalPixels = 0;
  for (const frame of frames) {
    const decoded = await decodeCompressedDicomFrame(frame, codec, customDecoder);
    width ||= decoded.width;
    height ||= decoded.height;
    totalPixels = validateDecodedCompressedFrame(
      decoded.width,
      decoded.height,
      decoded.rgba.length,
      width,
      height,
      totalPixels,
      expectedBounds,
    );
    rgbaFrames.push(decoded.rgba);
  }
  return { width, height, rgbaFrames };
}

export * from "./dicomweb-client.js";

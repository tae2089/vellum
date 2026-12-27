import { VellumError } from "../errors.js";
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

function concatChunks(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function readBotOffsets(botBytes: Uint8Array): number[] {
  const dv = new DataView(botBytes.buffer, botBytes.byteOffset, botBytes.byteLength);
  const offsets: number[] = [];
  for (let i = 0; i + 4 <= botBytes.byteLength; i += 4) {
    offsets.push(dv.getUint32(i, true));
  }
  return offsets;
}

function isJpegSoi(data: Uint8Array): boolean {
  return data.byteLength >= 2 && data[0] === 0xff && data[1] === 0xd8;
}

function groupFragmentsWithoutBot(
  fragments: ReadonlyArray<{ offset: number; data: Uint8Array }>,
  numberOfFrames?: number,
): Uint8Array[] {
  if (fragments.length === 0) return [];
  // When BOT is empty and fragments start with JPEG SOI (0xFFD8), group continuation fragments (#832).
  if (isJpegSoi(fragments[0]?.data ?? new Uint8Array(0))) {
    const grouped: Uint8Array[][] = [];
    for (const frag of fragments) {
      if (isJpegSoi(frag.data) || grouped.length === 0) grouped.push([frag.data]);
      else grouped.at(-1)?.push(frag.data);
    }
    return grouped.map(concatChunks);
  }
  if (numberOfFrames === 1 && fragments.length > 1) {
    return [concatChunks(fragments.map((f) => f.data))];
  }
  return fragments.map((f) => f.data);
}

function groupFragmentsByBot(
  fragments: ReadonlyArray<{ offset: number; data: Uint8Array }>,
  botOffsets: readonly number[],
  numberOfFrames?: number,
): Uint8Array[] {
  if (botOffsets.length === 0) {
    return groupFragmentsWithoutBot(fragments, numberOfFrames);
  }
  const frames: Uint8Array[] = [];
  for (let i = 0; i < botOffsets.length; i++) {
    const start = botOffsets[i] ?? 0;
    const end = botOffsets[i + 1] ?? Number.POSITIVE_INFINITY;
    const parts = fragments.filter((f) => f.offset >= start && f.offset < end).map((f) => f.data);
    if (parts.length > 0) frames.push(concatChunks(parts));
  }
  return frames;
}

/**
 * Extracts individual compressed frame byte payloads from DICOM encapsulated pixel data,
 * reading the Basic Offset Table (`FFFE,E000`), grouping multi-fragment frames when BOT is
 * empty (using JPEG SOI markers or `numberOfFrames`), and stopping at `FFFE,E0DD` (#832).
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
    const end = Math.min(pixelData.byteLength, cursor + length);
    const payload = pixelData.subarray(cursor, end);
    if (!seenBot) {
      seenBot = true;
      botOffsets = readBotOffsets(payload);
      dataOrigin = end;
    } else {
      fragments.push({ offset: cursor - 8 - dataOrigin, data: payload });
    }
    cursor = end;
  }
  return groupFragmentsByBot(fragments, botOffsets, numberOfFrames);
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
  const bitmap = await createImageBitmap(new Blob([copy], { type: "image/jpeg" }));
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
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
    bitmap.close();
  }
}

/** Decodes all encapsulated compressed DICOM frames into RGBA buffers via `decodeCompressedDicomFrame` (#832). */
export async function decodeAllCompressedDicomFrames(
  frames: readonly Uint8Array[],
  codec: DicomCompressedCodec,
  customDecoder?: DicomFrameDecoderFn,
): Promise<{ width: number; height: number; rgbaFrames: Uint8ClampedArray[] }> {
  if (frames.length === 0) {
    throw incompleteDicomPixels(`Compressed DICOM (${codec}) contains no frames.`);
  }
  const rgbaFrames: Uint8ClampedArray[] = [];
  let width = 0;
  let height = 0;
  for (const frame of frames) {
    const decoded = await decodeCompressedDicomFrame(frame, codec, customDecoder);
    width ||= decoded.width;
    height ||= decoded.height;
    const sameSize =
      width > 0 && height > 0 && decoded.width === width && decoded.height === height;
    if (!sameSize || decoded.rgba.length !== width * height * 4) {
      throw incompleteDicomPixels();
    }
    rgbaFrames.push(decoded.rgba);
  }
  return { width, height, rgbaFrames };
}

export * from "./dicomweb-client.js";

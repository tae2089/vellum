import { VellumError } from "../errors.js";
import {
  assertDicomPixelBounds,
  MAX_DICOM_FRAME_PIXELS,
  MAX_DICOM_FRAMES,
  MAX_DICOM_TOTAL_PIXELS,
} from "./dicom-pixel.js";

export interface DicomExpectedFrameBounds {
  rows?: number;
  columns?: number;
  numberOfFrames?: number;
  maxTotalPixels?: number;
}

/** Validates that a Basic Offset Table payload length is a multiple of 4 bytes (#1295). */
export function validateBotByteLength(byteLength: number): void {
  if (byteLength % 4 !== 0) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `DICOM Basic Offset Table length (${byteLength}) must be a multiple of 4 bytes.`,
    );
  }
}

/** Validates BOT offset ordering, bounds, and alignment against encapsulated fragments (#1295). */
export function validateEncapsulatedBot(
  botOffsets: readonly number[],
  fragmentOffsets: readonly number[],
  totalFragmentBytes: number,
): void {
  if (botOffsets.length === 0) return;
  if (fragmentOffsets.length === 0) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      "DICOM Basic Offset Table references frames but no pixel fragments exist.",
    );
  }
  const validStarts = new Set<number>(fragmentOffsets);
  let prev = -1;
  for (const offset of botOffsets) {
    if (!Number.isFinite(offset) || offset < 0 || offset >= totalFragmentBytes) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `DICOM Basic Offset Table entry (${offset}) is out of bounds (total ${totalFragmentBytes}).`,
      );
    }
    if (offset <= prev) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `DICOM Basic Offset Table entries must be strictly ascending (${offset} <= ${prev}).`,
      );
    }
    if (!validStarts.has(offset)) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `DICOM Basic Offset Table entry (${offset}) does not align with a fragment header.`,
      );
    }
    prev = offset;
  }
}

/** Validates declared frame bounds before decoding compressed frames (#1295). */
export function assertCompressedFrameCountAndBounds(
  frameCount: number,
  expected?: DicomExpectedFrameBounds,
): void {
  if (frameCount > MAX_DICOM_FRAMES) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `DICOM frame count (${frameCount}) exceeds allowed limit (${MAX_DICOM_FRAMES}).`,
    );
  }
  if (expected?.rows !== undefined && expected.columns !== undefined) {
    assertDicomPixelBounds(
      expected.rows,
      expected.columns,
      1,
      Math.max(frameCount, expected.numberOfFrames ?? 1),
    );
  }
}

/** Verifies decoded frame size matches header Rows/Columns and stays within cumulative pixel caps (#1295). */
export function validateDecodedCompressedFrame(
  decodedWidth: number,
  decodedHeight: number,
  rgbaLength: number,
  firstWidth: number,
  firstHeight: number,
  previousTotalPixels: number,
  expected?: DicomExpectedFrameBounds,
): number {
  if (decodedWidth <= 0 || decodedHeight <= 0) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Decoded DICOM frame has non-positive size.", {
      details: { reason: "DICOM_DIMENSIONS_MISMATCH" },
    });
  }
  if (expected?.columns !== undefined && expected.rows !== undefined) {
    if (decodedWidth !== expected.columns || decodedHeight !== expected.rows) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `Decoded DICOM frame size (${decodedWidth}x${decodedHeight}) does not match header (${expected.columns}x${expected.rows}).`,
        { details: { reason: "DICOM_DIMENSIONS_MISMATCH" } },
      );
    }
  }
  if (decodedWidth !== firstWidth || decodedHeight !== firstHeight) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `Decoded DICOM frame size (${decodedWidth}x${decodedHeight}) differs from first frame (${firstWidth}x${firstHeight}).`,
      { details: { reason: "DICOM_DIMENSIONS_MISMATCH" } },
    );
  }
  const framePixels = decodedWidth * decodedHeight;
  const maxTotal = expected?.maxTotalPixels ?? MAX_DICOM_TOTAL_PIXELS;
  const nextTotal = previousTotalPixels + framePixels;
  if (
    !Number.isFinite(framePixels) ||
    framePixels > MAX_DICOM_FRAME_PIXELS ||
    nextTotal > maxTotal
  ) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      "DICOM total pixel count exceeds allowed memory limit.",
      { details: { reason: "DICOM_PIXEL_LIMIT_EXCEEDED" } },
    );
  }
  if (rgbaLength !== framePixels * 4) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "DICOM pixel data is missing or truncated.", {
      details: { reason: "DICOM_PIXELS_INCOMPLETE" },
    });
  }
  return nextTotal;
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

function isJpegSoi(data: Uint8Array): boolean {
  return data.byteLength >= 2 && data[0] === 0xff && data[1] === 0xd8;
}

/** Reads and validates Basic Offset Table 32-bit LE entries (#1295). */
export function readValidatedBotOffsets(botBytes: Uint8Array): number[] {
  validateBotByteLength(botBytes.byteLength);
  const dv = new DataView(botBytes.buffer, botBytes.byteOffset, botBytes.byteLength);
  const offsets: number[] = [];
  for (let i = 0; i + 4 <= botBytes.byteLength; i += 4) offsets.push(dv.getUint32(i, true));
  return offsets;
}

function groupByBotOffsets(
  fragments: ReadonlyArray<{ offset: number; data: Uint8Array }>,
  botOffsets: readonly number[],
): Uint8Array[] {
  const frames: Uint8Array[] = [];
  for (let i = 0; i < botOffsets.length; i++) {
    const start = botOffsets[i] ?? 0;
    const end = botOffsets[i + 1] ?? Number.POSITIVE_INFINITY;
    const parts = fragments.filter((f) => f.offset >= start && f.offset < end).map((f) => f.data);
    if (parts.length > 0) frames.push(concatChunks(parts));
  }
  return frames;
}

function groupByJpegSoi(
  fragments: ReadonlyArray<{ offset: number; data: Uint8Array }>,
): Uint8Array[] {
  const grouped: Uint8Array[][] = [];
  for (const frag of fragments) {
    if (isJpegSoi(frag.data) || grouped.length === 0) grouped.push([frag.data]);
    else grouped.at(-1)?.push(frag.data);
  }
  return grouped.map(concatChunks);
}

/** Groups encapsulated fragments by BOT offsets, SOI markers, or `numberOfFrames` (#832, #1295). */
export function groupEncapsulatedFragments(
  fragments: ReadonlyArray<{ offset: number; data: Uint8Array }>,
  botOffsets: readonly number[],
  totalFragmentBytes: number,
  numberOfFrames?: number,
): Uint8Array[] {
  validateEncapsulatedBot(
    botOffsets,
    fragments.map((f) => f.offset),
    totalFragmentBytes,
  );
  if (botOffsets.length > 0) return groupByBotOffsets(fragments, botOffsets);
  if (fragments.length === 0) return [];
  if (isJpegSoi(fragments[0]?.data ?? new Uint8Array(0))) return groupByJpegSoi(fragments);
  if (numberOfFrames === 1 && fragments.length > 1) {
    return [concatChunks(fragments.map((f) => f.data))];
  }
  return fragments.map((f) => f.data);
}

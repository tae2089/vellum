import { documentWarnings } from "../document-warnings.js";
import { VellumError } from "../errors.js";
import {
  type DicomFrameDecoderFn,
  decodeAllCompressedDicomFrames,
  extractEncapsulatedDicomFrames,
  getDicomTransferSyntaxCodec,
  isCompressedDicomTransferSyntax,
} from "./dicom-compressed.js";
import {
  assertDicomPixelBounds,
  createEmptyPaletteLut,
  type DicomPaletteLut,
  type DicomPixelArray,
  extractDicomFrames,
  renderDicomFrameRgba,
  validateDicomPixelFormat,
} from "./dicom-pixel.js";
import { incompleteDicomPixels } from "./dicom-pixel-error.js";
import { DICOM_RLE_TS, extractEncapsulatedRlePixels } from "./dicom-rle.js";
import {
  applyDicomTag,
  type DicomState,
  IMPLICIT_VR_LE,
  parseDicomTagLength,
  skipUndefinedSequence,
} from "./dicom-tags.js";

export interface DicomImageData {
  rows: number;
  columns: number;
  bitsAllocated: number;
  bitsStored: number;
  highBit: number;
  pixelRepresentation: number;
  samplesPerPixel: number;
  planarConfiguration: number;
  photometricInterpretation: string;
  numberOfFrames: number;
  windowCenter: number;
  windowWidth: number;
  rescaleSlope: number;
  rescaleIntercept: number;
  rawPixels: DicomPixelArray;
  frames: DicomPixelArray[];
  rgba: Uint8ClampedArray;
  palette?: DicomPaletteLut;
  decodedRgbaFrames?: Uint8ClampedArray[];
  warnings: string[];
}

export function isDicomPart10Magic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 132 &&
    bytes[128] === 0x44 &&
    bytes[129] === 0x49 &&
    bytes[130] === 0x43 &&
    bytes[131] === 0x4d
  );
}

function computeAutoWindow(
  frames: readonly DicomPixelArray[],
  slope: number,
  intercept: number,
): { center: number; width: number } {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const frame of frames) {
    for (let i = 0; i < frame.length; i++) {
      const val = (frame[i] ?? 0) * slope + intercept;
      if (val < min) min = val;
      if (val > max) max = val;
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { center: 128, width: 256 };
  const range = max - min;
  return { center: (min + max) / 2, width: range > 0 ? range : 1 };
}

function handleEncapsulatedPixelData(
  bytes: Uint8Array,
  view: DataView,
  s: DicomState,
  dataStart: number,
): void {
  // Always enforce pixel/frame bounds before decompressing encapsulated streams (#862).
  assertDicomPixelBounds(s.rows, s.columns, s.samplesPerPixel, s.numberOfFrames);
  if (s.transferSyntax === DICOM_RLE_TS) {
    s.pixelDataFound = true;
    s.pixelData = extractEncapsulatedRlePixels(
      bytes,
      view,
      dataStart,
      s.columns,
      s.rows,
      s.bitsAllocated,
      s.samplesPerPixel,
      s.numberOfFrames,
    );
    return;
  }
  if (isCompressedDicomTransferSyntax(s.transferSyntax)) {
    const codec = getDicomTransferSyntaxCodec(s.transferSyntax);
    if (!s.allowCompressed || !codec) {
      throw new VellumError(
        "UNSUPPORTED_FORMAT",
        `Compressed DICOM (${codec ?? s.transferSyntax}) requires async DicomDocumentAdapter.load() with decodeCompressedDicomFrame or a custom frame decoder.`,
      );
    }
    s.compressedCodec = codec;
    s.compressedFrames = extractEncapsulatedDicomFrames(
      bytes.subarray(dataStart),
      s.numberOfFrames,
    );
    s.pixelDataFound = true;
    return;
  }
  throw new VellumError(
    "UNSUPPORTED_FORMAT",
    "Encapsulated/compressed DICOM pixel data is not supported.",
  );
}

// Validate item lengths before a decoder can accept a partial fragment.
function pixelSequenceEnd(view: DataView, start: number, s: DicomState): number | null {
  let cursor = start;
  let fragments = 0;
  while (cursor + 8 <= view.byteLength) {
    const group = view.getUint16(cursor, true);
    const element = view.getUint16(cursor + 2, true);
    const length = view.getUint32(cursor + 4, true);
    if (group === 0xfffe && element === 0xe0dd) return cursor + 8;
    if (group !== 0xfffe || element !== 0xe000) return null;
    if (cursor + 8 + length > view.byteLength) {
      throw incompleteDicomPixels();
    }
    // RLE stores one frame per non-empty item after the Basic Offset Table.
    if (cursor !== start && length > 0) fragments++;
    if (s.transferSyntax === DICOM_RLE_TS && fragments > s.numberOfFrames) s.extraFrames = true;
    cursor += 8 + length;
  }
  return null;
}

function scanSequence(
  bytes: Uint8Array,
  view: DataView,
  s: DicomState,
  tag: number,
  start: number,
  implicitVr: boolean,
): number | null {
  if (tag !== 0x7fe00010 || s.pixelDataFound) {
    return skipUndefinedSequence(view, bytes, start, implicitVr);
  }
  const end = pixelSequenceEnd(view, start, s);
  handleEncapsulatedPixelData(bytes, view, s, start);
  return end;
}

function scanDicomTags(bytes: Uint8Array, view: DataView, s: DicomState): void {
  let cursor = 132;
  while (cursor + 8 <= bytes.length) {
    const group = view.getUint16(cursor, true);
    const tag = (group << 16) | view.getUint16(cursor + 2, true);
    const implicitVr = group > 0x0002 && s.transferSyntax === IMPLICIT_VR_LE;
    const header = parseDicomTagLength(view, bytes, cursor, implicitVr);
    if (!header) break;
    const { length, dataStart } = header;
    if (length === 0xffffffff) {
      const end = scanSequence(bytes, view, s, tag, dataStart, implicitVr);
      if (end === null) break;
      cursor = end;
      continue;
    }
    // After Pixel Data, check structure only. Later tags must not change decoding.
    if (!s.pixelDataFound) {
      const sl = bytes.subarray(dataStart, dataStart + length);
      applyDicomTag(s, view, tag, dataStart, length, sl);
    }
    cursor = dataStart + length;
  }
  s.partialMetadata = cursor !== bytes.length;
}

function dicomWarnings(s: DicomState, count: number): string[] {
  const warnings: string[] = [];
  if (s.extraFrames || count !== s.numberOfFrames) warnings.push(documentWarnings.dicomFrameCount);
  else if (count > 1) warnings.push(`DICOM contains ${count} frames (all exposed as pages).`);
  if (s.partialMetadata) warnings.push(documentWarnings.dicomMetadata);
  return warnings;
}

function initDicomState(allowCompressed = false): DicomState {
  return {
    rows: 1,
    columns: 1,
    bitsAllocated: 8,
    bitsStored: null,
    highBit: null,
    pixelRepresentation: 0,
    samplesPerPixel: 1,
    planarConfiguration: 0,
    numberOfFrames: 1,
    photometric: "MONOCHROME2",
    transferSyntax: "",
    windowCenter: null,
    windowWidth: null,
    rescaleSlope: 1,
    rescaleIntercept: 0,
    pixelDataFound: false,
    pixelData: new Uint8Array(0),
    palette: createEmptyPaletteLut(),
    allowCompressed,
  };
}

function finalizeDicomState(s: DicomState): DicomImageData {
  validateDicomPixelFormat(s.photometric, s.planarConfiguration, s.palette);
  const bitsStored = s.bitsStored ?? s.bitsAllocated;
  const highBit = s.highBit ?? bitsStored - 1;
  const pixelMeta = {
    rows: s.rows,
    columns: s.columns,
    bitsAllocated: s.bitsAllocated,
    bitsStored,
    highBit,
    pixelRepresentation: s.pixelRepresentation,
    samplesPerPixel: s.samplesPerPixel,
    planarConfiguration: s.planarConfiguration,
    photometricInterpretation: s.photometric,
    rescaleSlope: s.rescaleSlope,
    rescaleIntercept: s.rescaleIntercept,
    palette: s.palette,
  };
  const frames = extractDicomFrames(s.pixelData, s.pixelDataFound, pixelMeta, s.numberOfFrames);
  const frameBytes = s.rows * s.columns * s.samplesPerPixel * (s.bitsAllocated / 8);
  const expectedBytes = frameBytes * s.numberOfFrames;
  const extraBytes = s.pixelData.length - expectedBytes;
  const padded = expectedBytes % 2 === 1 && extraBytes === 1;
  if (!padded && extraBytes >= frameBytes) s.extraFrames = true;
  const rawPixels = frames[0] ?? new Uint8Array(0);
  const autoWin =
    s.windowCenter === null || s.windowWidth === null
      ? computeAutoWindow(frames, s.rescaleSlope, s.rescaleIntercept)
      : { center: s.windowCenter, width: s.windowWidth };
  const windowCenter = s.windowCenter ?? autoWin.center;
  const windowWidth = s.windowWidth ?? autoWin.width;
  return {
    ...pixelMeta,
    numberOfFrames: s.numberOfFrames,
    windowCenter,
    windowWidth,
    rawPixels,
    frames,
    rgba: renderDicomFrameRgba(rawPixels, pixelMeta, windowCenter, windowWidth),
    warnings: dicomWarnings(s, frames.length),
  };
}

/** Parses DICOM Part 10 (Explicit & Implicit VR LE) tags with validation, color spaces, multi-frame & signed BitsStored. */
export function parseDicomPart10(bytes: Uint8Array): DicomImageData {
  if (!isDicomPart10Magic(bytes)) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Invalid DICOM Part 10 magic header (DICM).");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const s = initDicomState(false);
  scanDicomTags(bytes, view, s);
  return finalizeDicomState(s);
}

/** Parses DICOM Part 10 asynchronously, decoding JPEG/JPEG2000 frames via `decodeCompressedDicomFrame` (#832). */
export async function parseDicomPart10Async(
  bytes: Uint8Array,
  customDecoder?: DicomFrameDecoderFn,
): Promise<DicomImageData> {
  if (!isDicomPart10Magic(bytes)) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Invalid DICOM Part 10 magic header (DICM).");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const s = initDicomState(true);
  scanDicomTags(bytes, view, s);
  if (!s.compressedFrames || !s.compressedCodec) return finalizeDicomState(s);
  const decoded = await decodeAllCompressedDicomFrames(
    s.compressedFrames,
    s.compressedCodec,
    customDecoder,
  );
  const count = decoded.rgbaFrames.length;
  if (decoded.width < s.columns || decoded.height < s.rows) {
    throw incompleteDicomPixels();
  }
  return {
    rows: decoded.height,
    columns: decoded.width,
    bitsAllocated: s.bitsAllocated,
    bitsStored: s.bitsStored ?? s.bitsAllocated,
    highBit: s.highBit ?? (s.bitsStored ?? s.bitsAllocated) - 1,
    pixelRepresentation: s.pixelRepresentation,
    samplesPerPixel: 4,
    planarConfiguration: 0,
    photometricInterpretation: s.photometric,
    numberOfFrames: count,
    windowCenter: s.windowCenter ?? 128,
    windowWidth: s.windowWidth ?? 256,
    rescaleSlope: s.rescaleSlope,
    rescaleIntercept: s.rescaleIntercept,
    rawPixels: new Uint8Array(0),
    frames: [],
    rgba: decoded.rgbaFrames[0] ?? new Uint8ClampedArray(0),
    decodedRgbaFrames: decoded.rgbaFrames,
    warnings: dicomWarnings(s, count),
  };
}

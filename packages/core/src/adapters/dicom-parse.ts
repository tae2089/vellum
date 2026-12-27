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
  DICOM_FG_PARSE_WARNING,
  PER_FRAME_FG_TAG,
  parseFunctionalGroupSequence,
  type ResolvedDicomFrameTransform,
  resolveFrameTransforms,
  SHARED_FG_TAG,
} from "./dicom-functional-groups.js";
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
  /** Resolved per-frame rescale/window metadata from Enhanced DICOM functional groups (#1683). */
  frameTransforms?: ResolvedDicomFrameTransform[];
  /** True when Enhanced DICOM functional groups could not be parsed cleanly; HU readouts are withheld (#1683). */
  huUnavailable?: boolean;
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

function recordFunctionalGroup(
  bytes: Uint8Array,
  view: DataView,
  s: DicomState,
  tag: number,
  start: number,
  end: number | null,
  implicitVr: boolean,
): number | null {
  const parsed = parseFunctionalGroupSequence(view, bytes, start, end, implicitVr);
  if (parsed.parseError) s.functionalGroupError = true;
  if (tag === SHARED_FG_TAG && parsed.items[0]) s.sharedTransform = parsed.items[0];
  else if (tag === PER_FRAME_FG_TAG && parsed.items.length > 0) s.perFrameTransforms = parsed.items;
  return parsed.nextCursor;
}

function scanSequence(
  bytes: Uint8Array,
  view: DataView,
  s: DicomState,
  tag: number,
  start: number,
  implicitVr: boolean,
  vr: string,
): number | null {
  const innerImplicit = implicitVr || vr === "UN";
  if ((tag === SHARED_FG_TAG || tag === PER_FRAME_FG_TAG) && !s.pixelDataFound) {
    return recordFunctionalGroup(bytes, view, s, tag, start, null, innerImplicit);
  }
  if (tag !== 0x7fe00010 || s.pixelDataFound) {
    return skipUndefinedSequence(view, bytes, start, innerImplicit);
  }
  const end = pixelSequenceEnd(view, start, s);
  handleEncapsulatedPixelData(bytes, view, s, start);
  return end;
}

function applyDefinedTag(
  bytes: Uint8Array,
  view: DataView,
  s: DicomState,
  tag: number,
  vr: string,
  dataStart: number,
  length: number,
  implicitVr: boolean,
): void {
  if (s.pixelDataFound) return;
  if (tag === SHARED_FG_TAG || tag === PER_FRAME_FG_TAG) {
    recordFunctionalGroup(
      bytes,
      view,
      s,
      tag,
      dataStart,
      dataStart + length,
      implicitVr || vr === "UN",
    );
    return;
  }
  applyDicomTag(s, view, tag, dataStart, length, bytes.subarray(dataStart, dataStart + length));
}

function scanDicomTags(bytes: Uint8Array, view: DataView, s: DicomState): void {
  let cursor = 132;
  while (cursor + 8 <= bytes.length) {
    const group = view.getUint16(cursor, true);
    const tag = (group << 16) | view.getUint16(cursor + 2, true);
    const implicitVr = group > 0x0002 && s.transferSyntax === IMPLICIT_VR_LE;
    const header = parseDicomTagLength(view, bytes, cursor, implicitVr);
    if (!header) {
      if (tag === SHARED_FG_TAG || tag === PER_FRAME_FG_TAG) s.functionalGroupError = true;
      break;
    }
    const { vr, length, dataStart } = header;
    if (length === 0xffffffff) {
      const end = scanSequence(bytes, view, s, tag, dataStart, implicitVr, vr);
      if (end === null) break;
      cursor = end;
      continue;
    }
    // After Pixel Data, check structure only. Later tags must not change decoding.
    applyDefinedTag(bytes, view, s, tag, vr, dataStart, length, implicitVr);
    cursor = dataStart + length;
  }
  s.partialMetadata = cursor !== bytes.length;
}

function dicomWarnings(s: DicomState, count: number): string[] {
  const warnings: string[] = [];
  if (s.extraFrames || count !== s.numberOfFrames) warnings.push(documentWarnings.dicomFrameCount);
  else if (count > 1) warnings.push(`DICOM contains ${count} frames (all exposed as pages).`);
  if (s.functionalGroupError) warnings.push(DICOM_FG_PARSE_WARNING);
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
  const { first: f0, frameTransforms } = resolveFrameTransforms(
    frames.length,
    s,
    s.sharedTransform,
    s.perFrameTransforms,
    (idx, slope, intercept) => {
      const pf = s.perFrameTransforms?.[idx];
      const hasPerFrameRescale =
        pf?.rescaleSlope !== undefined || pf?.rescaleIntercept !== undefined;
      const targetFrame = hasPerFrameRescale ? frames[idx] : undefined;
      return computeAutoWindow(targetFrame ? [targetFrame] : frames, slope, intercept);
    },
  );
  const meta0 = {
    ...pixelMeta,
    rescaleSlope: f0.rescaleSlope,
    rescaleIntercept: f0.rescaleIntercept,
  };
  return {
    ...meta0,
    numberOfFrames: s.numberOfFrames,
    windowCenter: f0.windowCenter,
    windowWidth: f0.windowWidth,
    rawPixels,
    frames,
    rgba: renderDicomFrameRgba(rawPixels, meta0, f0.windowCenter, f0.windowWidth),
    ...(frameTransforms ? { frameTransforms } : {}),
    ...(s.functionalGroupError ? { huUnavailable: true } : {}),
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
    { rows: s.rows, columns: s.columns, numberOfFrames: s.numberOfFrames },
  );
  const count = decoded.rgbaFrames.length;
  const { first: f0, frameTransforms } = resolveFrameTransforms(
    count,
    s,
    s.sharedTransform,
    s.perFrameTransforms,
  );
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
    windowCenter: f0.windowCenter,
    windowWidth: f0.windowWidth,
    rescaleSlope: f0.rescaleSlope,
    rescaleIntercept: f0.rescaleIntercept,
    rawPixels: new Uint8Array(0),
    frames: [],
    rgba: decoded.rgbaFrames[0] ?? new Uint8ClampedArray(0),
    decodedRgbaFrames: decoded.rgbaFrames,
    ...(frameTransforms ? { frameTransforms } : {}),
    ...(s.functionalGroupError ? { huUnavailable: true } : {}),
    warnings: dicomWarnings(s, count),
  };
}

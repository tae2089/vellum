import { VellumError } from "../errors.js";
import { renderMonochromeLutRgba } from "./dicom-lut.js";
import { incompleteDicomPixels } from "./dicom-pixel-error.js";
import type { DicomVoiLut, DicomVoiLutFunction } from "./dicom-voi-lut.js";

export type DicomPixelArray = Uint8Array | Uint16Array | Int16Array | Uint32Array | Int32Array;

export interface DicomPaletteLut {
  redDesc: [number, number, number] | null;
  greenDesc: [number, number, number] | null;
  blueDesc: [number, number, number] | null;
  redData: Uint8Array | null;
  greenData: Uint8Array | null;
  blueData: Uint8Array | null;
}

export interface DicomPixelMeta {
  rows: number;
  columns: number;
  bitsAllocated: number;
  bitsStored: number;
  highBit: number;
  pixelRepresentation: number;
  samplesPerPixel: number;
  planarConfiguration: number;
  photometricInterpretation: string;
  rescaleSlope: number;
  rescaleIntercept: number;
  palette?: DicomPaletteLut;
  voiLut?: DicomVoiLut;
  voiLutFunction?: DicomVoiLutFunction;
}

const SUPPORTED_PHOTOMETRICS = new Set([
  "MONOCHROME1",
  "MONOCHROME2",
  "RGB",
  "YBR_FULL",
  "PALETTE COLOR",
]);

export function createEmptyPaletteLut(): DicomPaletteLut {
  return {
    redDesc: null,
    greenDesc: null,
    blueDesc: null,
    redData: null,
    greenData: null,
    blueData: null,
  };
}

export function validateDicomPixelFormat(
  photometric: string,
  planarConfiguration: number,
  palette?: DicomPaletteLut,
): void {
  if (!SUPPORTED_PHOTOMETRICS.has(photometric)) {
    throw new VellumError(
      "UNSUPPORTED_FORMAT",
      `Unsupported DICOM PhotometricInterpretation: ${photometric}.`,
    );
  }
  if (planarConfiguration !== 0 && planarConfiguration !== 1) {
    throw new VellumError(
      "UNSUPPORTED_FORMAT",
      `Unsupported DICOM PlanarConfiguration: ${planarConfiguration}.`,
    );
  }
  if (
    photometric === "PALETTE COLOR" &&
    (!palette?.redData || !palette.greenData || !palette.blueData)
  ) {
    throw new VellumError(
      "UNSUPPORTED_FORMAT",
      "Unsupported DICOM PALETTE COLOR without palette LUTs.",
    );
  }
}

function normalizeSampleBits(
  rawUnsigned: number,
  bitsStored: number,
  highBit: number,
  pixelRepresentation: number,
): number {
  const shift = Math.max(0, highBit + 1 - bitsStored);
  const mask = bitsStored >= 32 ? 0xffffffff : (1 << bitsStored) - 1;
  const masked = (rawUnsigned >>> shift) & mask;
  if (pixelRepresentation === 1 && bitsStored > 0 && bitsStored < 32) {
    const signBit = 1 << (bitsStored - 1);
    return (masked & signBit) !== 0 ? masked - (1 << bitsStored) : masked;
  }
  return masked;
}

export const MAX_DICOM_FRAMES = 4096;
export const MAX_DICOM_FRAME_PIXELS = 64_000_000;
export const MAX_DICOM_TOTAL_PIXELS = 256_000_000;

/** Validates DICOM dimensions, frame count, and total pixel bounds before allocating pixel buffers (#862). */
export function assertDicomPixelBounds(
  rows: number,
  columns: number,
  samplesPerPixel: number,
  numberOfFrames: number,
): void {
  if (rows <= 0 || columns <= 0 || samplesPerPixel <= 0) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      "DICOM dimensions and samplesPerPixel must be positive.",
    );
  }
  if (numberOfFrames <= 0 || numberOfFrames > MAX_DICOM_FRAMES) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `DICOM NumberOfFrames (${numberOfFrames}) exceeds allowed limit (${MAX_DICOM_FRAMES}).`,
    );
  }
  const framePixels = rows * columns;
  if (
    !Number.isFinite(framePixels) ||
    framePixels > MAX_DICOM_FRAME_PIXELS ||
    framePixels * numberOfFrames > MAX_DICOM_TOTAL_PIXELS
  ) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      "DICOM total pixel count exceeds allowed memory limit.",
    );
  }
}

export function extractDicomFrames(
  pixelData: Uint8Array,
  pixelDataFound: boolean,
  meta: DicomPixelMeta,
  numberOfFrames: number,
): DicomPixelArray[] {
  assertDicomPixelBounds(meta.rows, meta.columns, meta.samplesPerPixel, numberOfFrames);
  const framePixels = meta.rows * meta.columns;
  if (meta.bitsAllocated !== 8 && meta.bitsAllocated !== 16 && meta.bitsAllocated !== 32) {
    throw new VellumError(
      "UNSUPPORTED_FORMAT",
      `Unsupported DICOM BitsAllocated: ${meta.bitsAllocated}. Supported values are 8, 16, and 32.`,
    );
  }
  const countPerFrame = framePixels * meta.samplesPerPixel;
  const bytesPerSample = meta.bitsAllocated / 8;
  const frameBytes = countPerFrame * bytesPerSample;
  const totalBytes = frameBytes * numberOfFrames;
  if (!pixelDataFound || pixelData.byteLength < totalBytes) {
    throw incompleteDicomPixels(
      `DICOM pixel data is missing or truncated (${pixelData.byteLength} < ${totalBytes} bytes).`,
    );
  }
  const frames: DicomPixelArray[] = [];
  for (let f = 0; f < numberOfFrames; f++) {
    const slice = pixelData.subarray(f * frameBytes, (f + 1) * frameBytes);
    frames.push(extractSingleFrame(slice, countPerFrame, meta));
  }
  return frames;
}

function extract32BitFrame(
  pv: DataView,
  count: number,
  bitsStored: number,
  highBit: number,
  signed: boolean,
): DicomPixelArray {
  const fullWidth = bitsStored >= 32;
  if (signed) {
    const out = new Int32Array(count);
    for (let i = 0; i < count; i++) {
      out[i] = fullWidth
        ? pv.getInt32(i * 4, true)
        : normalizeSampleBits(pv.getUint32(i * 4, true), bitsStored, highBit, 1);
    }
    return out;
  }
  const out = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = fullWidth
      ? pv.getUint32(i * 4, true)
      : normalizeSampleBits(pv.getUint32(i * 4, true), bitsStored, highBit, 0);
  }
  return out;
}

function extract16BitFrame(
  pv: DataView,
  count: number,
  bitsStored: number,
  highBit: number,
  signed: boolean,
): DicomPixelArray {
  if (signed) {
    const out = new Int16Array(count);
    for (let i = 0; i < count; i++) {
      out[i] = normalizeSampleBits(pv.getUint16(i * 2, true), bitsStored, highBit, 1);
    }
    return out;
  }
  const out = new Uint16Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = normalizeSampleBits(pv.getUint16(i * 2, true), bitsStored, highBit, 0);
  }
  return out;
}

function extract8BitFrame(
  slice: Uint8Array,
  count: number,
  bitsStored: number,
  highBit: number,
  signed: boolean,
): DicomPixelArray {
  if (signed) {
    const out = new Int16Array(count);
    for (let i = 0; i < count; i++) {
      out[i] = normalizeSampleBits(slice[i] ?? 0, bitsStored, highBit, 1);
    }
    return out;
  }
  const out = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = normalizeSampleBits(slice[i] ?? 0, bitsStored, highBit, 0);
  }
  return out;
}

function extractSingleFrame(
  slice: Uint8Array,
  count: number,
  meta: DicomPixelMeta,
): DicomPixelArray {
  const signed = meta.pixelRepresentation === 1;
  if (meta.bitsAllocated === 8) {
    return extract8BitFrame(slice, count, meta.bitsStored, meta.highBit, signed);
  }
  const pv = new DataView(slice.buffer, slice.byteOffset, slice.byteLength);
  if (meta.bitsAllocated === 32) {
    return extract32BitFrame(pv, count, meta.bitsStored, meta.highBit, signed);
  }
  return extract16BitFrame(pv, count, meta.bitsStored, meta.highBit, signed);
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function readChannelByte(
  raw: DicomPixelArray,
  pixelIndex: number,
  channel: number,
  pixelCount: number,
  planarConfig: number,
  bitsAllocated: number,
): number {
  const idx = planarConfig === 1 ? channel * pixelCount + pixelIndex : pixelIndex * 3 + channel;
  const v = raw[idx] ?? 0;
  return bitsAllocated === 16 ? clampByte(v >> 8) : clampByte(v);
}

function lookupPaletteChannel(
  data: Uint8Array,
  desc: [number, number, number] | null,
  pixelVal: number,
): number {
  const entryCount = desc ? (desc[0] === 0 ? 65536 : desc[0]) : data.byteLength;
  const firstMapped = desc ? desc[1] : 0;
  const bits = desc ? desc[2] : 8;
  const idx = Math.max(0, Math.min(entryCount - 1, pixelVal - firstMapped));
  if (bits === 16 && idx * 2 + 1 < data.byteLength) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    return view.getUint16(idx * 2, true) >> 8;
  }
  return data[idx] ?? 0;
}

function renderColorPixels(
  raw: DicomPixelArray,
  meta: Pick<
    DicomPixelMeta,
    | "rows"
    | "columns"
    | "bitsAllocated"
    | "samplesPerPixel"
    | "planarConfiguration"
    | "photometricInterpretation"
    | "palette"
  >,
): Uint8ClampedArray | null {
  const count = meta.rows * meta.columns;
  const rgba = new Uint8ClampedArray(count * 4);
  if (meta.photometricInterpretation === "PALETTE COLOR") {
    const pal = meta.palette;
    if (!pal?.redData || !pal.greenData || !pal.blueData) {
      throw new VellumError(
        "UNSUPPORTED_FORMAT",
        "Unsupported DICOM PALETTE COLOR without palette LUTs.",
      );
    }
    for (let i = 0; i < count; i++) {
      const idx = raw[i] ?? 0;
      rgba[i * 4] = lookupPaletteChannel(pal.redData, pal.redDesc, idx);
      rgba[i * 4 + 1] = lookupPaletteChannel(pal.greenData, pal.greenDesc, idx);
      rgba[i * 4 + 2] = lookupPaletteChannel(pal.blueData, pal.blueDesc, idx);
      rgba[i * 4 + 3] = 255;
    }
    return rgba;
  }
  if (meta.photometricInterpretation === "YBR_FULL") {
    for (let i = 0; i < count; i++) {
      const y = readChannelByte(raw, i, 0, count, meta.planarConfiguration, meta.bitsAllocated);
      const cb = readChannelByte(raw, i, 1, count, meta.planarConfiguration, meta.bitsAllocated);
      const cr = readChannelByte(raw, i, 2, count, meta.planarConfiguration, meta.bitsAllocated);
      rgba[i * 4] = clampByte(y + 1.402 * (cr - 128));
      rgba[i * 4 + 1] = clampByte(y - 0.344136 * (cb - 128) - 0.714136 * (cr - 128));
      rgba[i * 4 + 2] = clampByte(y + 1.772 * (cb - 128));
      rgba[i * 4 + 3] = 255;
    }
    return rgba;
  }
  if (meta.samplesPerPixel === 3 || meta.photometricInterpretation === "RGB") {
    for (let i = 0; i < count; i++) {
      rgba[i * 4] = readChannelByte(raw, i, 0, count, meta.planarConfiguration, meta.bitsAllocated);
      rgba[i * 4 + 1] = readChannelByte(
        raw,
        i,
        1,
        count,
        meta.planarConfiguration,
        meta.bitsAllocated,
      );
      rgba[i * 4 + 2] = readChannelByte(
        raw,
        i,
        2,
        count,
        meta.planarConfiguration,
        meta.bitsAllocated,
      );
      rgba[i * 4 + 3] = 255;
    }
    return rgba;
  }
  return null;
}

export function renderDicomFrameRgba(
  raw: DicomPixelArray,
  meta: Pick<
    DicomPixelMeta,
    | "rows"
    | "columns"
    | "bitsAllocated"
    | "samplesPerPixel"
    | "planarConfiguration"
    | "photometricInterpretation"
    | "rescaleSlope"
    | "rescaleIntercept"
    | "palette"
    | "voiLut"
    | "voiLutFunction"
  >,
  windowCenter: number,
  windowWidth: number,
): Uint8ClampedArray {
  const colorRgba = renderColorPixels(raw, meta);
  if (colorRgba) return colorRgba;
  const lutOpts =
    meta.voiLut || meta.voiLutFunction
      ? {
          ...(meta.voiLut ? { voiLut: meta.voiLut } : {}),
          ...(meta.voiLutFunction ? { voiLutFunction: meta.voiLutFunction } : {}),
        }
      : undefined;
  return renderMonochromeLutRgba(
    raw,
    meta.rows * meta.columns,
    meta.rescaleSlope,
    meta.rescaleIntercept,
    windowCenter,
    windowWidth,
    meta.photometricInterpretation === "MONOCHROME1",
    lutOpts,
  );
}

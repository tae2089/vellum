import type { DicomPixelArray } from "./dicom-pixel.js";
import {
  type DicomVoiLut,
  type DicomVoiLutFunction,
  evaluateSigmoidWindow,
  evaluateVoiLut,
} from "./dicom-voi-lut.js";

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 4;

export function packGrayRgba32(px: number): number {
  return IS_LITTLE_ENDIAN
    ? (0xff000000 | (px << 16) | (px << 8) | px) >>> 0
    : ((px << 24) | (px << 16) | (px << 8) | 0xff) >>> 0;
}

export interface DicomMonochromeLutOptions {
  voiLut?: DicomVoiLut;
  voiLutFunction?: DicomVoiLutFunction;
}

function mapModalityGray(
  hu: number,
  low: number,
  safeWidth: number,
  windowCenter: number,
  invert: boolean,
  options?: DicomMonochromeLutOptions,
): number {
  if (options?.voiLut) return evaluateVoiLut(options.voiLut, hu, invert);
  if (options?.voiLutFunction === "SIGMOID") {
    return evaluateSigmoidWindow(hu, windowCenter, safeWidth, invert);
  }
  const norm = Math.max(0, Math.min(255, Math.round(((hu - low) / safeWidth) * 255)));
  return invert ? 255 - norm : norm;
}

function buildGrayLut32(
  size: number,
  offset: number,
  slope: number,
  intercept: number,
  windowCenter: number,
  low: number,
  safeWidth: number,
  invert: boolean,
  options?: DicomMonochromeLutOptions,
): Uint32Array {
  const lut = new Uint32Array(size);
  for (let i = 0; i < size; i++) {
    const hu = (i - offset) * slope + intercept;
    lut[i] = packGrayRgba32(mapModalityGray(hu, low, safeWidth, windowCenter, invert, options));
  }
  return lut;
}

/**
 * Renders monochrome DICOM pixels using an 8-bit (256) or 16-bit (65,536) packed RGBA
 * `Uint32Array` lookup table supporting LINEAR, SIGMOID, and VOI LUT (0028,3010) (#411, #1686).
 */
export function renderMonochromeLutRgba(
  raw: DicomPixelArray,
  count: number,
  slope: number,
  intercept: number,
  windowCenter: number,
  windowWidth: number,
  invert: boolean,
  options?: DicomMonochromeLutOptions,
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(count * 4);
  const safeWidth = Math.max(1e-6, windowWidth);
  const low = windowCenter - safeWidth / 2;
  const dst32 = new Uint32Array(rgba.buffer);

  if (raw instanceof Uint8Array || raw instanceof Uint16Array || raw instanceof Int16Array) {
    const is8 = raw instanceof Uint8Array;
    const isSigned = raw instanceof Int16Array;
    const lutSize = is8 ? 256 : 65_536;
    const offset = isSigned ? 32_768 : 0;
    const lut = buildGrayLut32(
      lutSize,
      offset,
      slope,
      intercept,
      windowCenter,
      low,
      safeWidth,
      invert,
      options,
    );
    for (let i = 0; i < count; i++) {
      dst32[i] = lut[(raw[i] ?? 0) + offset] ?? 0xff000000;
    }
    return rgba;
  }

  for (let i = 0; i < count; i++) {
    const hu = (raw[i] ?? 0) * slope + intercept;
    dst32[i] = packGrayRgba32(mapModalityGray(hu, low, safeWidth, windowCenter, invert, options));
  }
  return rgba;
}

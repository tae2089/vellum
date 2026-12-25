import type { DicomPixelArray } from "./dicom-pixel.js";

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 4;

export function packGrayRgba32(px: number): number {
  return IS_LITTLE_ENDIAN
    ? (0xff000000 | (px << 16) | (px << 8) | px) >>> 0
    : ((px << 24) | (px << 16) | (px << 8) | 0xff) >>> 0;
}

function buildGrayLut32(
  size: number,
  offset: number,
  slope: number,
  intercept: number,
  low: number,
  safeWidth: number,
  invert: boolean,
): Uint32Array {
  const lut = new Uint32Array(size);
  for (let i = 0; i < size; i++) {
    const hu = (i - offset) * slope + intercept;
    const norm = Math.max(0, Math.min(255, Math.round(((hu - low) / safeWidth) * 255)));
    lut[i] = packGrayRgba32(invert ? 255 - norm : norm);
  }
  return lut;
}

/**
 * Renders monochrome DICOM pixels using an 8-bit (256) or 16-bit (65,536) packed RGBA
 * `Uint32Array` Window/Level lookup table (#411).
 */
export function renderMonochromeLutRgba(
  raw: DicomPixelArray,
  count: number,
  slope: number,
  intercept: number,
  windowCenter: number,
  windowWidth: number,
  invert: boolean,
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
    const lut = buildGrayLut32(lutSize, offset, slope, intercept, low, safeWidth, invert);
    for (let i = 0; i < count; i++) {
      dst32[i] = lut[(raw[i] ?? 0) + offset] ?? 0xff000000;
    }
    return rgba;
  }

  for (let i = 0; i < count; i++) {
    const hu = (raw[i] ?? 0) * slope + intercept;
    const norm = Math.max(0, Math.min(255, Math.round(((hu - low) / safeWidth) * 255)));
    dst32[i] = packGrayRgba32(invert ? 255 - norm : norm);
  }
  return rgba;
}

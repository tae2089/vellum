import { expect, it } from "vitest";
import {
  officeBitmapPointsPerPixel,
  rememberOfficeBitmapDensity,
} from "../../src/adapters/office-image-cache.js";

function jfif(units: number, x: number, y: number) {
  return Uint8Array.of(
    0xff,
    0xd8,
    0xff,
    0xe0,
    0,
    16,
    0x4a,
    0x46,
    0x49,
    0x46,
    0,
    1,
    1,
    units,
    x >> 8,
    x & 255,
    y >> 8,
    y & 255,
    0,
    0,
    0xff,
    0xd9,
  );
}

function scale(bytes: Uint8Array) {
  const bitmap = { width: 96, height: 96 } as ImageBitmap;
  rememberOfficeBitmapDensity(bitmap, bytes);
  return officeBitmapPointsPerPixel(bitmap);
}

it("#3740 uses JFIF physical units and independent axes", () => {
  expect(scale(jfif(1, 192, 144))).toEqual({ x: 0.375, y: 0.5 });
  expect(scale(jfif(2, 100, 100)).x).toBeCloseTo(72 / 254, 6);
});

it("#3740 keeps existing tile size for invalid, truncated or unitless JPEG metadata", () => {
  for (const bytes of [
    jfif(0, 192, 144),
    jfif(1, 0, 192),
    jfif(1, 192, 144).slice(0, 18),
    new Uint8Array(),
  ]) {
    expect(scale(bytes)).toEqual({ x: 0.75, y: 0.75 });
  }
});

function exifJpeg(little: boolean, orientation: number) {
  const bytes = new Uint8Array(92);
  bytes.set([0xff, 0xd8, 0xff, 0xe1, 0, 86, 0x45, 0x78, 0x69, 0x66, 0, 0]);
  bytes.set([0xff, 0xd9], 90);
  const tiff = new DataView(bytes.buffer, 12, 78);
  tiff.setUint16(0, little ? 0x4949 : 0x4d4d);
  tiff.setUint16(2, 42, little);
  tiff.setUint32(4, 8, little);
  tiff.setUint16(8, 4, little);
  const tags = [
    [0x112, 3, orientation],
    [0x11a, 5, 62],
    [0x11b, 5, 70],
    [0x128, 3, 2],
  ] as const;
  tags.forEach(([tag, type, value], i) => {
    const at = 10 + 12 * i;
    tiff.setUint16(at, tag, little);
    tiff.setUint16(at + 2, type, little);
    tiff.setUint32(at + 4, 1, little);
    if (type === 3) tiff.setUint16(at + 8, value, little);
    else tiff.setUint32(at + 8, value, little);
  });
  tiff.setUint32(62, 192, little);
  tiff.setUint32(66, 1, little);
  tiff.setUint32(70, 144, little);
  tiff.setUint32(74, 1, little);
  return bytes;
}

it("#3740 uses EXIF rational densities and swaps axes after quarter-turn orientation", () => {
  expect(scale(exifJpeg(false, 1))).toEqual({ x: 0.375, y: 0.5 });
  expect(scale(exifJpeg(true, 6))).toEqual({ x: 0.5, y: 0.375 });
});

import { parseDrawingPercent } from "./drawing-percent.js";

type Rgb = [number, number, number];

export function srgbToLinear(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

export function linearToSrgb(channel: number): number {
  return channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055;
}

/** Encodes DrawingML scRGB as normalized sRGB without rounding before transforms. */
export function parseScrgbChannels(
  rRaw: string | null,
  gRaw: string | null,
  bRaw: string | null,
): Rgb | null {
  const r = parseDrawingPercent(rRaw);
  const g = parseDrawingPercent(gRaw);
  const b = parseDrawingPercent(bRaw);
  if (r === undefined || g === undefined || b === undefined) return null;
  return [linearToSrgb(r), linearToSrgb(g), linearToSrgb(b)];
}

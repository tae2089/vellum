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
  const r = rRaw !== null ? Number.parseFloat(rRaw) : Number.NaN;
  const g = gRaw !== null ? Number.parseFloat(gRaw) : Number.NaN;
  const b = bRaw !== null ? Number.parseFloat(bRaw) : Number.NaN;
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return null;
  return [linearToSrgb(r / 100000), linearToSrgb(g / 100000), linearToSrgb(b / 100000)];
}

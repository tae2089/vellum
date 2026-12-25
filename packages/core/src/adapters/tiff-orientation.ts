/** Applies TIFF Orientation tag (274, values 1..8) to an RGBA buffer (#678). */
export function applyTiffOrientationRgba(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  orientation: number,
): { width: number; height: number; rgba: Uint8ClampedArray } {
  if (orientation <= 1 || orientation > 8) return { width, height, rgba: src };
  const swap = orientation >= 5;
  const outW = swap ? height : width;
  const outH = swap ? width : height;
  const dst = new Uint8ClampedArray(src.byteLength);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let dx = x;
      let dy = y;
      switch (orientation) {
        case 2:
          dx = width - 1 - x;
          break;
        case 3:
          dx = width - 1 - x;
          dy = height - 1 - y;
          break;
        case 4:
          dy = height - 1 - y;
          break;
        case 5:
          dx = y;
          dy = x;
          break;
        case 6:
          dx = height - 1 - y;
          dy = x;
          break;
        case 7:
          dx = height - 1 - y;
          dy = width - 1 - x;
          break;
        case 8:
          dx = y;
          dy = width - 1 - x;
          break;
      }
      const si = (y * width + x) * 4;
      const di = (dy * outW + dx) * 4;
      dst[di] = src[si] ?? 0;
      dst[di + 1] = src[si + 1] ?? 0;
      dst[di + 2] = src[si + 2] ?? 0;
      dst[di + 3] = src[si + 3] ?? 255;
    }
  }
  return { width: outW, height: outH, rgba: dst };
}

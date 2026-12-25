const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 4;

let scratchAligned = new Uint8Array(0);

function getAlignedSource(src: Uint8Array, byteSize: number): Uint8Array {
  if ((src.byteOffset & 3) === 0 && src.byteLength >= byteSize) {
    return src;
  }
  if (scratchAligned.byteLength < byteSize) {
    scratchAligned = new Uint8Array(byteSize);
  }
  scratchAligned.set(src.subarray(0, byteSize), 0);
  return scratchAligned;
}

/** Releases the reusable alignment scratch buffer used by `swizzleBgraToRgba`. */
export function resetSwizzleScratch(): void {
  scratchAligned = new Uint8Array(0);
}

/**
 * Converts a packed BGRA bitmap into an RGBA `Uint8ClampedArray` using 32-bit
 * word bitwise swaps on little-endian hosts (with aligned scratch buffer reuse).
 */
export function swizzleBgraToRgba(
  src: Uint8Array,
  width: number,
  height: number,
): Uint8ClampedArray {
  const pixelCount = width * height;
  const byteSize = pixelCount * 4;
  const dst = new Uint8ClampedArray(byteSize);

  if (IS_LITTLE_ENDIAN) {
    const alignedSrc = getAlignedSource(src, byteSize);
    const src32 = new Uint32Array(alignedSrc.buffer, alignedSrc.byteOffset, pixelCount);
    const dst32 = new Uint32Array(dst.buffer, dst.byteOffset, pixelCount);
    for (let i = 0; i < pixelCount; i++) {
      const px = src32[i] ?? 0;
      dst32[i] = ((px & 0xff00ff00) | ((px & 0x00ff0000) >>> 16) | ((px & 0x000000ff) << 16)) >>> 0;
    }
    return dst;
  }

  for (let i = 0; i < pixelCount; i++) {
    const offset = i * 4;
    dst[offset] = src[offset + 2] ?? 0;
    dst[offset + 1] = src[offset + 1] ?? 0;
    dst[offset + 2] = src[offset] ?? 0;
    dst[offset + 3] = src[offset + 3] ?? 255;
  }
  return dst;
}

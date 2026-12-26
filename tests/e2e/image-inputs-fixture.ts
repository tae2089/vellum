export type ImageFormat = "gif" | "webp" | "jpeg" | "png";

/** Run with page.evaluate. Keep the same opaque, eight-color scene in all four encodings. */
export function createImageSample(format: ImageFormat) {
  const width = 320;
  const height = 180;
  const mimeType = `image/${format}`;
  const name = `lake.${format === "jpeg" ? "jpg" : format}`;
  // Palette index bits in WebP literal order (green, red, blue).
  const palette = Array.from({ length: 8 }, (_, i) => [
    i & 2 ? 251 : 20,
    i & 1 ? 224 : 82,
    i & 4 ? 184 : 63,
  ]);
  const pixels = new Uint8Array(width * height);
  function landscape(x: number, y: number) {
    if (y >= 116) {
      if (y > 133 + x / 3 || y > 141 + (width - x) / 2) return 0;
      if (Math.abs(x - 228) < 17 - (y - 116) / 3 && y % 6 < 2) return 7;
      return 5;
    }
    if (y > 70 + x / 3 || y > 76 + (width - x) / 2) return 0;
    if (y > 34 + Math.abs(x - 91) * 0.73 || y > 65 + Math.abs(x - 164) * 0.65) return 4;
    if ((x - 228) ** 2 + (y - 53) ** 2 <= 26 ** 2) return 2;
    return 7;
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) pixels[y * width + x] = landscape(x, y);
  }

  function canvasImage() {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Missing image fixture canvas");
    const image = context.createImageData(width, height);
    pixels.forEach((pixel, i) => {
      image.data.set(palette[pixel] ?? [], 4 * i);
      image.data[4 * i + 3] = 255;
    });
    context.putImageData(image, 0, 0);
    const url = canvas.toDataURL(mimeType, 0.98);
    if (!url.startsWith(`data:${mimeType};base64,`))
      throw new Error(`Could not encode ${mimeType}`);
    return url.slice(url.indexOf(",") + 1);
  }

  function base64(bytes: number[]) {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 4096) {
      binary += String.fromCharCode(...bytes.slice(i, i + 4096));
    }
    return btoa(binary);
  }

  // Canvas cannot export GIF. A clear code before each 3-bit palette literal
  // keeps the LZW codes four bits wide, one complete pair per byte.
  function gif() {
    const size = [width & 255, width >> 8, height & 255, height >> 8];
    const bytes = [
      ...new TextEncoder().encode("GIF89a"),
      ...size,
      0xf2,
      0,
      0,
      ...palette.flat(),
      0x2c,
      0,
      0,
      0,
      0,
      ...size,
      0,
      3,
    ];
    const literals = pixels.map((pixel) => (pixel << 4) | 8);
    for (let offset = 0; offset < literals.length; offset += 255) {
      const block = literals.subarray(offset, offset + 255);
      bytes.push(block.length, ...block);
    }
    bytes.push(1, 9, 0, 0x3b);
    return base64(bytes);
  }

  // WebKit does not always offer a canvas WebP encoder. Use VP8L with two
  // symbols per color channel and no transforms, color cache or back-references.
  function webp() {
    const data: number[] = [0x2f];
    let bits = 0;
    let count = 0;
    function put(value: number, length: number) {
      bits |= value << count;
      count += length;
      while (count >= 8) {
        data.push(bits & 255);
        bits >>>= 8;
        count -= 8;
      }
    }
    put(width - 1, 14);
    put(height - 1, 14);
    put(0, 7); // Opaque, version 0, no transforms, cache or meta Huffman image.
    for (const channel of [1, 0, 2]) {
      put(7, 3); // Simple prefix code, two eight-bit symbols.
      put(palette[0]?.[channel] ?? 0, 8);
      put(palette[7]?.[channel] ?? 0, 8);
    }
    put(5, 3); // Constant alpha.
    put(255, 8);
    put(1, 4); // Constant distance code 0.
    for (const pixel of pixels) put(pixel, 3);
    if (count) data.push(bits);
    const uint32 = (value: number) => [
      value & 255,
      (value >> 8) & 255,
      (value >> 16) & 255,
      value >>> 24,
    ];
    const encoder = new TextEncoder();
    const padding = data.length % 2;
    return base64([
      ...encoder.encode("RIFF"),
      ...uint32(12 + data.length + padding),
      ...encoder.encode("WEBPVP8L"),
      ...uint32(data.length),
      ...data,
      ...new Array<number>(padding).fill(0),
    ]);
  }

  return {
    name,
    mimeType,
    width,
    height,
    base64: format === "gif" ? gif() : format === "webp" ? webp() : canvasImage(),
  };
}

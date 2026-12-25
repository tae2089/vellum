interface ParsedPng {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  interlace: number;
  idat: Uint8Array;
  palette: Uint8Array | null;
}

const ADAM7_PASSES: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
];

function isJpegSofMarker(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

function jpegColorSpace(comps: number): string {
  if (comps === 1) return "/DeviceGray";
  if (comps === 4) return "/DeviceCMYK";
  return "/DeviceRGB";
}

function readUint16Be(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function parseJpegInfo(
  bytes: Uint8Array,
): { width: number; height: number; colorSpace: string } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = bytes[offset + 1] ?? 0;
    if (marker === 0xd9 || marker === 0xda) break;
    if (isJpegSofMarker(marker)) {
      const height = readUint16Be(bytes, offset + 5);
      const width = readUint16Be(bytes, offset + 7);
      const colorSpace = jpegColorSpace(bytes[offset + 9] ?? 3);
      return width > 0 && height > 0 ? { width, height, colorSpace } : null;
    }
    offset += 2 + Math.max(2, readUint16Be(bytes, offset + 2));
  }
  return null;
}

function concatChunks(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((s, p) => s + p.byteLength, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of chunks) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  return out;
}

function readChunkType(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0,
  );
}

function isValidIhdr(parsed: {
  width: number;
  height: number;
  interlace: number;
  idatCount: number;
}): boolean {
  return (
    parsed.width > 0 &&
    parsed.height > 0 &&
    parsed.idatCount > 0 &&
    (parsed.interlace === 0 || parsed.interlace === 1)
  );
}

function parsePngChunks(bytes: Uint8Array): ParsedPng | null {
  if (bytes.length < 33 || bytes[0] !== 0x89 || bytes[1] !== 0x50) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 2;
  let interlace = 0;
  const idatParts: Uint8Array[] = [];
  let palette: Uint8Array | null = null;
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const len = view.getUint32(offset, false);
    const type = readChunkType(bytes, offset + 4);
    const dataStart = offset + 8;
    const dataEnd = Math.min(bytes.length, dataStart + len);
    if (type === "IHDR" && dataEnd - dataStart >= 13) {
      width = view.getUint32(dataStart, false);
      height = view.getUint32(dataStart + 4, false);
      bitDepth = bytes[dataStart + 8] ?? 8;
      colorType = bytes[dataStart + 9] ?? 2;
      interlace = bytes[dataStart + 12] ?? 0;
    } else if (type === "IDAT") {
      idatParts.push(bytes.subarray(dataStart, dataEnd));
    } else if (type === "PLTE") {
      palette = bytes.subarray(dataStart, dataEnd);
    } else if (type === "IEND") break;
    offset = dataStart + len + 4;
  }
  if (!isValidIhdr({ width, height, interlace, idatCount: idatParts.length })) return null;
  return { width, height, bitDepth, colorType, interlace, idat: concatChunks(idatParts), palette };
}

async function inflateZlib(data: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const readable = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(c) {
      c.enqueue(copy);
      c.close();
    },
  }).pipeThrough(new DecompressionStream("deflate"));
  const reader = readable.getReader();
  const chunks: Uint8Array[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  return concatChunks(chunks);
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function unfilterByte(filter: number, val: number, a: number, b: number, c: number): number {
  if (filter === 1) return (val + a) & 0xff;
  if (filter === 2) return (val + b) & 0xff;
  if (filter === 3) return (val + ((a + b) >> 1)) & 0xff;
  if (filter === 4) return (val + paethPredictor(a, b, c)) & 0xff;
  return val;
}

function unfilterScanlines(
  raw: Uint8Array,
  rawOffset: number,
  stride: number,
  height: number,
  bpp: number,
): Uint8Array {
  const out = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[rawOffset + y * (stride + 1)] ?? 0;
    const rowIn = rawOffset + y * (stride + 1) + 1;
    const rowOut = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? (out[rowOut + x - bpp] ?? 0) : 0;
      const b = y > 0 ? (out[rowOut - stride + x] ?? 0) : 0;
      const c = x >= bpp && y > 0 ? (out[rowOut - stride + x - bpp] ?? 0) : 0;
      out[rowOut + x] = unfilterByte(filter, raw[rowIn + x] ?? 0, a, b, c);
    }
  }
  return out;
}

function channelCount(colorType: number): number {
  if (colorType === 2) return 3;
  if (colorType === 4) return 2;
  if (colorType === 6) return 4;
  return 1;
}

function readSampleByte(
  scan: Uint8Array,
  rowStart: number,
  x: number,
  ch: number,
  channels: number,
  bitDepth: number,
): number {
  if (bitDepth === 16) return scan[rowStart + (x * channels + ch) * 2] ?? 0;
  if (bitDepth === 8) return scan[rowStart + x * channels + ch] ?? 0;
  const bitPos = (x * channels + ch) * bitDepth;
  const byteVal = scan[rowStart + (bitPos >> 3)] ?? 0;
  const shift = 8 - bitDepth - (bitPos & 7);
  const rawVal = (byteVal >> shift) & ((1 << bitDepth) - 1);
  return channels === 1 ? rawVal : Math.round((rawVal * 255) / ((1 << bitDepth) - 1));
}

function writeDecodedPixel(
  dst: Uint8Array,
  dstIdx: number,
  scan: Uint8Array,
  rowStart: number,
  x: number,
  png: ParsedPng,
  channels: number,
): void {
  if (png.colorType === 3) {
    const pIdx = readSampleByte(scan, rowStart, x, 0, 1, png.bitDepth) * 3;
    const pal = png.palette;
    dst[dstIdx] = pal?.[pIdx] ?? 0;
    dst[dstIdx + 1] = pal?.[pIdx + 1] ?? 0;
    dst[dstIdx + 2] = pal?.[pIdx + 2] ?? 0;
    return;
  }
  const scaleGray = png.colorType === 0 && png.bitDepth < 8 ? 255 / ((1 << png.bitDepth) - 1) : 1;
  for (let c = 0; c < channels; c++) {
    const sample = readSampleByte(scan, rowStart, x, c, channels, png.bitDepth);
    dst[dstIdx + c] = c === 0 && scaleGray !== 1 ? Math.round(sample * scaleGray) : sample;
  }
}

function decodePngPixels8Bit(
  png: ParsedPng,
  raw: Uint8Array,
): { data: Uint8Array; channels: number } | null {
  if (png.colorType === 3 && !png.palette) return null;
  const srcChannels = channelCount(png.colorType);
  const outChannels = png.colorType === 3 ? 3 : srcChannels;
  const bpp = Math.max(1, Math.ceil((srcChannels * png.bitDepth) / 8));
  const out = new Uint8Array(png.width * png.height * outChannels);

  if (png.interlace === 0) {
    const stride = Math.ceil((png.width * srcChannels * png.bitDepth) / 8);
    const scan = unfilterScanlines(raw, 0, stride, png.height, bpp);
    for (let y = 0; y < png.height; y++) {
      for (let x = 0; x < png.width; x++) {
        writeDecodedPixel(
          out,
          (y * png.width + x) * outChannels,
          scan,
          y * stride,
          x,
          png,
          srcChannels,
        );
      }
    }
    return { data: out, channels: outChannels };
  }

  let rawOffset = 0;
  for (const [xStart, yStart, xStep, yStep] of ADAM7_PASSES) {
    const pw = Math.ceil((png.width - xStart) / xStep);
    const ph = Math.ceil((png.height - yStart) / yStep);
    if (pw <= 0 || ph <= 0) continue;
    const stride = Math.ceil((pw * srcChannels * png.bitDepth) / 8);
    const scan = unfilterScanlines(raw, rawOffset, stride, ph, bpp);
    rawOffset += ph * (stride + 1);
    for (let py = 0; py < ph; py++) {
      const y = yStart + py * yStep;
      for (let px = 0; px < pw; px++) {
        const x = xStart + px * xStep;
        writeDecodedPixel(
          out,
          (y * png.width + x) * outChannels,
          scan,
          py * stride,
          px,
          png,
          srcChannels,
        );
      }
    }
  }
  return { data: out, channels: outChannels };
}

function emitDecodedImage(
  width: number,
  height: number,
  data: Uint8Array,
  channels: number,
  addStreamObj: (dict: string, data: Uint8Array) => number,
): number {
  const pixelCount = width * height;
  if (channels === 1 || channels === 3) {
    const cs = channels === 3 ? "/DeviceRGB" : "/DeviceGray";
    return addStreamObj(
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace ${cs} /BitsPerComponent 8 /Length ${data.byteLength} >>`,
      data,
    );
  }
  const colorCh = channels - 1;
  const colorBytes = new Uint8Array(pixelCount * colorCh);
  const alphaBytes = new Uint8Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    for (let c = 0; c < colorCh; c++) colorBytes[i * colorCh + c] = data[i * channels + c] ?? 0;
    alphaBytes[i] = data[i * channels + colorCh] ?? 255;
  }
  const smaskId = addStreamObj(
    `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Length ${alphaBytes.byteLength} >>`,
    alphaBytes,
  );
  const cs = colorCh === 3 ? "/DeviceRGB" : "/DeviceGray";
  return addStreamObj(
    `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace ${cs} /BitsPerComponent 8 /SMask ${smaskId} 0 R /Length ${colorBytes.byteLength} >>`,
    colorBytes,
  );
}

/**
 * Embeds JPEG or PNG image bytes into a PDF XObject stream.
 * Properly decodes filtered sub-byte palettes, 16-bit channels, and Adam7 interlaced PNGs (#600).
 */
export async function embedImageXObject(
  bytes: Uint8Array,
  addStreamObj: (dict: string, data: Uint8Array) => number,
): Promise<number | null> {
  const jpeg = parseJpegInfo(bytes);
  if (jpeg) {
    return addStreamObj(
      `<< /Type /XObject /Subtype /Image /Width ${jpeg.width} /Height ${jpeg.height} /ColorSpace ${jpeg.colorSpace} /BitsPerComponent 8 /Filter /DCTDecode /Length ${bytes.byteLength} >>`,
      bytes,
    );
  }
  const png = parsePngChunks(bytes);
  if (!png) return null;
  if (png.interlace === 0 && png.bitDepth === 8 && (png.colorType === 0 || png.colorType === 2)) {
    const colors = png.colorType === 2 ? 3 : 1;
    const cs = colors === 3 ? "/DeviceRGB" : "/DeviceGray";
    return addStreamObj(
      `<< /Type /XObject /Subtype /Image /Width ${png.width} /Height ${png.height} /ColorSpace ${cs} /BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors ${colors} /BitsPerComponent 8 /Columns ${png.width} >> /Length ${png.idat.byteLength} >>`,
      png.idat,
    );
  }
  if (typeof DecompressionStream === "undefined") return null;
  try {
    const raw = await inflateZlib(png.idat);
    const decoded = decodePngPixels8Bit(png, raw);
    if (!decoded) return null;
    return emitDecodedImage(png.width, png.height, decoded.data, decoded.channels, addStreamObj);
  } catch {
    return null;
  }
}

interface ParsedPng {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  idat: Uint8Array;
  palette: Uint8Array | null;
}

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

function parsePngChunks(bytes: Uint8Array): ParsedPng | null {
  if (bytes.length < 33 || bytes[0] !== 0x89 || bytes[1] !== 0x50) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 2;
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
    } else if (type === "IDAT") {
      idatParts.push(bytes.subarray(dataStart, dataEnd));
    } else if (type === "PLTE") {
      palette = bytes.subarray(dataStart, dataEnd);
    } else if (type === "IEND") {
      break;
    }
    offset = dataStart + len + 4;
  }
  if (width <= 0 || height <= 0 || idatParts.length === 0) return null;
  return { width, height, bitDepth, colorType, idat: concatChunks(idatParts), palette };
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

function unfilterPngRows(raw: Uint8Array, width: number, height: number, bpp: number): Uint8Array {
  const stride = width * bpp;
  const out = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)] ?? 0;
    const rowIn = y * (stride + 1) + 1;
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

function unpackPaletteIndices(
  filteredRows: Uint8Array,
  width: number,
  height: number,
  bitDepth: number,
): Uint8Array {
  if (bitDepth === 8) return unfilterPngRows(filteredRows, width, height, 1);
  const stride = Math.ceil((width * bitDepth) / 8);
  const unpacked = new Uint8Array(width * height);
  const mask = (1 << bitDepth) - 1;
  let outIdx = 0;
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1) + 1;
    for (let x = 0; x < width; x++) {
      const bitPos = x * bitDepth;
      const byteVal = filteredRows[rowStart + (bitPos >> 3)] ?? 0;
      const shift = 8 - bitDepth - (bitPos & 7);
      unpacked[outIdx++] = (byteVal >> shift) & mask;
    }
  }
  return unpacked;
}

function embedPalettePng(
  png: ParsedPng,
  raw: Uint8Array,
  addStreamObj: (dict: string, data: Uint8Array) => number,
): number | null {
  if (!png.palette) return null;
  if (png.bitDepth !== 1 && png.bitDepth !== 2 && png.bitDepth !== 4 && png.bitDepth !== 8) {
    return null;
  }
  const indices = unpackPaletteIndices(raw, png.width, png.height, png.bitDepth);
  const rgb = new Uint8Array(png.width * png.height * 3);
  for (let i = 0; i < indices.length; i++) {
    const idx = (indices[i] ?? 0) * 3;
    rgb[i * 3] = png.palette[idx] ?? 0;
    rgb[i * 3 + 1] = png.palette[idx + 1] ?? 0;
    rgb[i * 3 + 2] = png.palette[idx + 2] ?? 0;
  }
  return addStreamObj(
    `<< /Type /XObject /Subtype /Image /Width ${png.width} /Height ${png.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${rgb.byteLength} >>`,
    rgb,
  );
}

function embedAlphaPng(
  png: ParsedPng,
  raw: Uint8Array,
  addStreamObj: (dict: string, data: Uint8Array) => number,
): number {
  const ch = png.colorType === 6 ? 4 : 2;
  const pixels = unfilterPngRows(raw, png.width, png.height, ch);
  const colorCh = ch - 1;
  const colorBytes = new Uint8Array(png.width * png.height * colorCh);
  const alphaBytes = new Uint8Array(png.width * png.height);
  for (let i = 0; i < png.width * png.height; i++) {
    for (let c = 0; c < colorCh; c++) colorBytes[i * colorCh + c] = pixels[i * ch + c] ?? 0;
    alphaBytes[i] = pixels[i * ch + colorCh] ?? 255;
  }
  const smaskId = addStreamObj(
    `<< /Type /XObject /Subtype /Image /Width ${png.width} /Height ${png.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Length ${alphaBytes.byteLength} >>`,
    alphaBytes,
  );
  const cs = colorCh === 3 ? "/DeviceRGB" : "/DeviceGray";
  return addStreamObj(
    `<< /Type /XObject /Subtype /Image /Width ${png.width} /Height ${png.height} /ColorSpace ${cs} /BitsPerComponent 8 /SMask ${smaskId} 0 R /Length ${colorBytes.byteLength} >>`,
    colorBytes,
  );
}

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
  if (png.colorType === 0 || png.colorType === 2) {
    const colors = png.colorType === 2 ? 3 : 1;
    const cs = colors === 3 ? "/DeviceRGB" : "/DeviceGray";
    return addStreamObj(
      `<< /Type /XObject /Subtype /Image /Width ${png.width} /Height ${png.height} /ColorSpace ${cs} /BitsPerComponent ${png.bitDepth} /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors ${colors} /BitsPerComponent ${png.bitDepth} /Columns ${png.width} >> /Length ${png.idat.byteLength} >>`,
      png.idat,
    );
  }
  if (typeof DecompressionStream === "undefined") return null;
  const raw = await inflateZlib(png.idat);
  if (png.colorType === 3) return embedPalettePng(png, raw, addStreamObj);
  if (png.colorType === 6 || png.colorType === 4) return embedAlphaPng(png, raw, addStreamObj);
  return null;
}

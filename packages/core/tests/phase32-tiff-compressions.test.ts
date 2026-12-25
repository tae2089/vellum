import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  parseTiffIfds,
  parseTiffIfdsAsync,
  TiffDocumentAdapter,
} from "../src/adapters/tiff-adapter.js";
import { decodeCcittGroup3, decodeCcittGroup4 } from "../src/adapters/tiff-ccitt.js";
import { decodeTiffLzw } from "../src/adapters/tiff-lzw.js";

function bumpEncWidth(nextCode: number, width: number): number {
  if (nextCode === 512) return 10;
  if (nextCode === 1024) return 11;
  if (nextCode === 2048) return 12;
  return width;
}

function encodeTiffLzw(input: Uint8Array): Uint8Array {
  const out: number[] = [];
  let bitBuf = 0;
  let bitCount = 0;
  const writeBits = (val: number, width: number) => {
    bitBuf = (bitBuf << width) | val;
    bitCount += width;
    while (bitCount >= 8) {
      bitCount -= 8;
      out.push((bitBuf >> bitCount) & 0xff);
    }
  };
  let dict = new Map<string, number>();
  let nextCode = 258;
  let width = 9;
  writeBits(256, width);
  let w = "";
  for (let i = 0; i < input.length; i++) {
    const ch = String.fromCharCode(input[i] ?? 0);
    const wc = w + ch;
    if (w === "" || dict.has(wc)) {
      w = wc;
      continue;
    }
    writeBits(w.length === 1 ? w.charCodeAt(0) : (dict.get(w) ?? 0), width);
    if (nextCode < 4096) {
      dict.set(wc, nextCode++);
      width = bumpEncWidth(nextCode, width);
    } else {
      writeBits(256, width);
      dict = new Map();
      nextCode = 258;
      width = 9;
    }
    w = ch;
  }
  if (w !== "") writeBits(w.length === 1 ? w.charCodeAt(0) : (dict.get(w) ?? 0), width);
  writeBits(257, width);
  if (bitCount > 0) out.push((bitBuf << (8 - bitCount)) & 0xff);
  return new Uint8Array(out);
}

class BitWriter {
  private readonly out: number[] = [];
  private buf = 0;
  private count = 0;
  write(bits: number, len: number) {
    for (let i = len - 1; i >= 0; i--) {
      this.buf = (this.buf << 1) | ((bits >> i) & 1);
      this.count += 1;
      if (this.count === 8) {
        this.out.push(this.buf);
        this.buf = 0;
        this.count = 0;
      }
    }
  }
  alignByte() {
    if (this.count > 0) {
      this.out.push(this.buf << (8 - this.count));
      this.buf = 0;
      this.count = 0;
    }
  }
  finish() {
    this.alignByte();
    return new Uint8Array(this.out);
  }
}

function writeIfdTag(
  view: DataView,
  pos: number,
  t: { tag: number; type: number; values: number[] },
  valCursor: number,
): number {
  const elemSize = t.type === 3 ? 2 : 4;
  view.setUint16(pos, t.tag, true);
  view.setUint16(pos + 2, t.type, true);
  view.setUint32(pos + 4, t.values.length, true);
  const put = (at: number, v: number) =>
    elemSize === 2 ? view.setUint16(at, v, true) : view.setUint32(at, v, true);
  if (t.values.length * elemSize <= 4) {
    for (let i = 0; i < t.values.length; i++) {
      put(pos + 8 + i * elemSize, t.values[i] ?? 0);
    }
    return valCursor;
  }
  view.setUint32(pos + 8, valCursor, true);
  let next = valCursor;
  for (const v of t.values) {
    put(next, v);
    next += elemSize;
  }
  return next;
}

function buildSinglePageTiff(
  tagsInput: Array<{ tag: number; type: number; values: number[] }>,
  chunks: Uint8Array[],
  useTiles = false,
): Uint8Array {
  const tags = tagsInput.map((t) => ({ ...t }));
  const ifdEnd = 8 + 2 + (tags.length + 2) * 12 + 4;
  let extraBytes = chunks.length > 1 ? chunks.length * 8 : 0;
  for (const t of tags) {
    const size = t.values.length * (t.type === 3 ? 2 : 4);
    if (size > 4) extraBytes += size;
  }
  let dataCursor = ifdEnd + extraBytes;
  const offsets = chunks.map((c) => {
    const off = dataCursor;
    dataCursor += c.byteLength;
    return off;
  });
  tags.push({ tag: useTiles ? 324 : 273, type: 4, values: offsets });
  tags.push({ tag: useTiles ? 325 : 279, type: 4, values: chunks.map((c) => c.byteLength) });
  tags.sort((a, b) => a.tag - b.tag);

  const buf = new Uint8Array(dataCursor);
  const view = new DataView(buf.buffer);
  buf[0] = 0x49;
  buf[1] = 0x49;
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);
  view.setUint16(8, tags.length, true);
  let pos = 10;
  let valCursor = ifdEnd;
  for (const t of tags) {
    valCursor = writeIfdTag(view, pos, t, valCursor);
    pos += 12;
  }
  view.setUint32(pos, 0, true);
  for (let i = 0; i < chunks.length; i++) {
    buf.set(chunks[i] ?? new Uint8Array(0), offsets[i] ?? 0);
  }
  return buf;
}

describe("Phase 32.1 — TIFF compressions (LZW, Deflate, CCITT G3/G4) & Tiled TIFF", () => {
  it("decodes TIFF LZW with Predictor=1 and horizontal differencing Predictor=2", () => {
    const rgb = new Uint8Array([
      255, 0, 0, 0, 255, 0, 0, 0, 255, 200, 200, 200, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110,
      120,
    ]);
    const lzwRaw = encodeTiffLzw(rgb);
    expect(Array.from(decodeTiffLzw(lzwRaw, rgb.length))).toEqual(Array.from(rgb));

    const tiff = buildSinglePageTiff(
      [
        { tag: 256, type: 4, values: [4] },
        { tag: 257, type: 4, values: [2] },
        { tag: 258, type: 3, values: [8, 8, 8] },
        { tag: 259, type: 3, values: [5] },
        { tag: 262, type: 3, values: [2] },
        { tag: 277, type: 3, values: [3] },
      ],
      [lzwRaw],
    );
    const pages = parseTiffIfds(tiff);
    expect(pages[0]?.rgba.slice(0, 4)).toEqual(new Uint8ClampedArray([255, 0, 0, 255]));
    expect(pages[0]?.rgba.slice(4, 8)).toEqual(new Uint8ClampedArray([0, 255, 0, 255]));

    // Predictor 2: horizontal difference encoding on 2x1 RGB
    const predInput = new Uint8Array([100, 50, 25, 20, 10, 5]); // -> (100,50,25), (120,60,30)
    const predTiff = buildSinglePageTiff(
      [
        { tag: 256, type: 4, values: [2] },
        { tag: 257, type: 4, values: [1] },
        { tag: 258, type: 3, values: [8, 8, 8] },
        { tag: 259, type: 3, values: [5] },
        { tag: 262, type: 3, values: [2] },
        { tag: 277, type: 3, values: [3] },
        { tag: 317, type: 3, values: [2] },
      ],
      [encodeTiffLzw(predInput)],
    );
    const predPages = parseTiffIfds(predTiff);
    expect(Array.from(predPages[0]?.rgba ?? [])).toEqual([100, 50, 25, 255, 120, 60, 30, 255]);

    // Multi-width transition (> 2048 dict entries)
    const big = new Uint8Array(4000);
    for (let i = 0; i < big.length; i++) big[i] = (i * 73 + (i >> 4)) & 0xff;
    expect(Array.from(decodeTiffLzw(encodeTiffLzw(big), big.length))).toEqual(Array.from(big));
  });

  it("decodes TIFF Deflate/ZIP (compression 8 and 32946) asynchronously", async () => {
    const rgb = new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120]);
    const compressed = new Uint8Array(deflateSync(rgb));
    for (const comp of [8, 32946]) {
      const tiff = buildSinglePageTiff(
        [
          { tag: 256, type: 4, values: [2] },
          { tag: 257, type: 4, values: [2] },
          { tag: 258, type: 3, values: [8, 8, 8] },
          { tag: 259, type: 3, values: [comp] },
          { tag: 262, type: 3, values: [2] },
          { tag: 277, type: 3, values: [3] },
        ],
        [compressed],
      );
      const pages = await parseTiffIfdsAsync(tiff);
      expect(pages[0]?.rgba.slice(0, 4)).toEqual(new Uint8ClampedArray([10, 20, 30, 255]));
      expect(pages[0]?.rgba.slice(12, 16)).toEqual(new Uint8ClampedArray([100, 110, 120, 255]));
    }
  });

  it("decodes CCITT Group 3 1D (no-EOL & EOL) and Group 4 2D MMR", () => {
    // Row: 4 white, 3 black, 1 white (width=8)
    // White(4)=1011(4), Black(3)=10(2), White(1)=000111(6)
    const g3NoEol = new BitWriter();
    g3NoEol.write(0xb, 4);
    g3NoEol.write(0x2, 2);
    g3NoEol.write(0x7, 6);
    const decodedG3 = decodeCcittGroup3(g3NoEol.finish(), 8, 1, false);
    expect(decodedG3[0]).toBe(0b00001110);

    const g3Eol = new BitWriter();
    g3Eol.write(0x1, 12); // EOL
    g3Eol.write(0xb, 4);
    g3Eol.write(0x2, 2);
    g3Eol.write(0x7, 6);
    expect(decodeCcittGroup3(g3Eol.finish(), 8, 1, true)[0]).toBe(0b00001110);

    // G4 2 rows (width=8): Row 0 via Horizontal(001) W4(1011) B3(10), V(0)(1) W1; Row 1 identical via V(0) V(0)
    const g4 = new BitWriter();
    g4.write(0x1, 3); // H
    g4.write(0xb, 4); // W(4)
    g4.write(0x2, 2); // B(3)
    g4.write(0x1, 1); // V(0) to end
    // Row 1: V(0), V(0) copies Row 0
    g4.write(0x1, 1);
    g4.write(0x1, 1);
    const g4Out = decodeCcittGroup4(g4.finish(), 8, 2);
    expect(g4Out[0]).toBe(0b00001110);
    expect(g4Out[1]).toBe(0b00001110);
  });

  it("assembles Tiled TIFF pages (non-multiple dimensions) with LZW tiles", async () => {
    // 5x2 RGB image with 4x2 tiles (2 tiles across, 1 down)
    const tile0 = new Uint8Array(4 * 2 * 3);
    const tile1 = new Uint8Array(4 * 2 * 3);
    // Tile 0: red pixels
    for (let i = 0; i < 8; i++) {
      tile0[i * 3] = 255;
      tile0[i * 3 + 1] = 0;
      tile0[i * 3 + 2] = 0;
    }
    // Tile 1: blue pixels (only col 0 is visible in 5px wide image)
    for (let i = 0; i < 8; i++) {
      tile1[i * 3] = 0;
      tile1[i * 3 + 1] = 0;
      tile1[i * 3 + 2] = 255;
    }
    const tiledTiff = buildSinglePageTiff(
      [
        { tag: 256, type: 4, values: [5] },
        { tag: 257, type: 4, values: [2] },
        { tag: 258, type: 3, values: [8, 8, 8] },
        { tag: 259, type: 3, values: [5] },
        { tag: 262, type: 3, values: [2] },
        { tag: 277, type: 3, values: [3] },
        { tag: 322, type: 4, values: [4] },
        { tag: 323, type: 4, values: [2] },
      ],
      [encodeTiffLzw(tile0), encodeTiffLzw(tile1)],
      true,
    );
    const pages = await parseTiffIfdsAsync(tiledTiff);
    expect(pages[0]?.width).toBe(5);
    expect(pages[0]?.height).toBe(2);
    // Pixel (0,0) = red from tile0
    expect(Array.from(pages[0]?.rgba.slice(0, 4) ?? [])).toEqual([255, 0, 0, 255]);
    // Pixel (4,0) = blue from tile1
    expect(Array.from(pages[0]?.rgba.slice(16, 20) ?? [])).toEqual([0, 0, 255, 255]);

    const adapter = new TiffDocumentAdapter();
    const info = await adapter.load(
      { bytes: tiledTiff, fileName: "tiled.tiff", mimeType: "image/tiff" },
      {},
    );
    expect(info.pageCount).toBe(1);
    expect(info.pages[0]?.width).toBe(5);
  });
});

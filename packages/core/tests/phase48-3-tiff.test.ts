import { describe, expect, it } from "vitest";
import {
  parseTiffIfdDescriptors,
  parseTiffIfdsAsync,
  TiffDocumentAdapter,
} from "../src/adapters/tiff-adapter.js";
import { reverseBitOrderBytes } from "../src/adapters/tiff-ccitt.js";

interface IfdSpec {
  width: number;
  height: number;
  compression?: number;
  photometric?: number;
  bitsPerSample?: number[];
  samplesPerPixel?: number;
  planarConfiguration?: number;
  predictor?: number;
  fillOrder?: number;
  newSubfileType?: number;
  extraSamples?: number;
  colorMap?: number[];
  tileWidth?: number;
  tileLength?: number;
  chunks: Uint8Array[];
}

interface TiffEntry {
  tag: number;
  type: number;
  count: number;
  data: Uint8Array;
}

const u32 = (v: number): Uint8Array => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v, true);
  return b;
};

const u16 = (v: number): Uint8Array => {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, v, true);
  return b;
};

const u16Arr = (vals: number[]): Uint8Array => {
  const b = new Uint8Array(vals.length * 2);
  const dv = new DataView(b.buffer);
  vals.forEach((v, i) => {
    dv.setUint16(i * 2, v, true);
  });
  return b;
};

const u32Arr = (vals: number[]): Uint8Array => {
  const b = new Uint8Array(vals.length * 4);
  const dv = new DataView(b.buffer);
  vals.forEach((v, i) => {
    dv.setUint32(i * 4, v, true);
  });
  return b;
};

function buildIfdEntries(p: IfdSpec, offsets: number[], counts: number[]): TiffEntry[] {
  const isTiled = Boolean(p.tileWidth && p.tileLength);
  const entries: TiffEntry[] = [
    { tag: 256, type: 4, count: 1, data: u32(p.width) },
    { tag: 257, type: 4, count: 1, data: u32(p.height) },
    {
      tag: 258,
      type: 3,
      count: (p.bitsPerSample ?? [8]).length,
      data: u16Arr(p.bitsPerSample ?? [8]),
    },
    { tag: 259, type: 3, count: 1, data: u16(p.compression ?? 1) },
    { tag: 262, type: 3, count: 1, data: u16(p.photometric ?? 2) },
    { tag: 277, type: 3, count: 1, data: u16(p.samplesPerPixel ?? 3) },
  ];
  if (p.newSubfileType !== undefined) {
    entries.push({ tag: 254, type: 4, count: 1, data: u32(p.newSubfileType) });
  }
  if (p.fillOrder !== undefined)
    entries.push({ tag: 266, type: 3, count: 1, data: u16(p.fillOrder) });
  if (p.planarConfiguration !== undefined) {
    entries.push({ tag: 284, type: 3, count: 1, data: u16(p.planarConfiguration) });
  }
  if (p.predictor !== undefined)
    entries.push({ tag: 317, type: 3, count: 1, data: u16(p.predictor) });
  if (p.colorMap)
    entries.push({ tag: 320, type: 3, count: p.colorMap.length, data: u16Arr(p.colorMap) });
  if (p.extraSamples !== undefined) {
    entries.push({ tag: 338, type: 3, count: 1, data: u16(p.extraSamples) });
  }
  if (isTiled && p.tileWidth && p.tileLength) {
    entries.push(
      { tag: 322, type: 4, count: 1, data: u32(p.tileWidth) },
      { tag: 323, type: 4, count: 1, data: u32(p.tileLength) },
      { tag: 324, type: 4, count: offsets.length, data: u32Arr(offsets) },
      { tag: 325, type: 4, count: counts.length, data: u32Arr(counts) },
    );
  } else {
    entries.push(
      { tag: 273, type: 4, count: offsets.length, data: u32Arr(offsets) },
      { tag: 278, type: 4, count: 1, data: u32(p.height) },
      { tag: 279, type: 4, count: counts.length, data: u32Arr(counts) },
    );
  }
  return entries.sort((a, b) => a.tag - b.tag);
}

function buildTiff(pages: IfdSpec[]): Uint8Array {
  const parts: Uint8Array[] = [];
  let cursor = 8;
  const header = new Uint8Array(8);
  const hdv = new DataView(header.buffer);
  header.set([0x49, 0x49, 0x2a, 0x00], 0);
  parts.push(header);
  const pushBytes = (data: Uint8Array): number => {
    const off = cursor;
    parts.push(data);
    cursor += data.byteLength;
    return off;
  };
  let prevNext: { buf: Uint8Array; off: number } | null = null;
  for (let pi = 0; pi < pages.length; pi++) {
    const p = pages[pi];
    if (!p) continue;
    const offsets = p.chunks.map((c) => pushBytes(c));
    const counts = p.chunks.map((c) => c.byteLength);
    const entries = buildIfdEntries(p, offsets, counts);
    const resolved = entries.map((e) => (e.data.byteLength > 4 ? pushBytes(e.data) : 0));
    const ifdStart = cursor;
    if (pi === 0) hdv.setUint32(4, ifdStart, true);
    if (prevNext) new DataView(prevNext.buf.buffer).setUint32(prevNext.off, ifdStart, true);
    const ifdBuf = new Uint8Array(2 + entries.length * 12 + 4);
    const idv = new DataView(ifdBuf.buffer);
    idv.setUint16(0, entries.length, true);
    entries.forEach((e, idx) => {
      const off = 2 + idx * 12;
      idv.setUint16(off, e.tag, true);
      idv.setUint16(off + 2, e.type, true);
      idv.setUint32(off + 4, e.count, true);
      if (e.data.byteLength <= 4) ifdBuf.set(e.data, off + 8);
      else idv.setUint32(off + 8, resolved[idx] ?? 0, true);
    });
    prevNext = { buf: ifdBuf, off: 2 + entries.length * 12 };
    pushBytes(ifdBuf);
  }
  const out = new Uint8Array(parts.reduce((a, b) => a + b.byteLength, 0));
  let pos = 0;
  for (const part of parts) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  return out;
}

function compositeOnWhite(rgba: Uint8ClampedArray): [number, number, number] {
  const r = rgba[0] ?? 0;
  const g = rgba[1] ?? 0;
  const b = rgba[2] ?? 0;
  const a = (rgba[3] ?? 255) / 255;
  return [
    Math.round(r * a + 255 * (1 - a)),
    Math.round(g * a + 255 * (1 - a)),
    Math.round(b * a + 255 * (1 - a)),
  ];
}

describe("Phase 48-3: TIFF decoder fixes", () => {
  it("#1498 skips thumbnail IFDs and preserves readable pages alongside unsupported JPEG pages", async () => {
    const tiff = buildTiff([
      {
        width: 2,
        height: 2,
        compression: 1,
        bitsPerSample: [8, 8, 8],
        samplesPerPixel: 3,
        chunks: [new Uint8Array(12).fill(200)],
      },
      {
        width: 1,
        height: 1,
        newSubfileType: 1,
        compression: 1,
        bitsPerSample: [8, 8, 8],
        samplesPerPixel: 3,
        chunks: [new Uint8Array(3)],
      },
      {
        width: 2,
        height: 2,
        compression: 7,
        bitsPerSample: [8, 8, 8],
        samplesPerPixel: 3,
        chunks: [new Uint8Array([0xff, 0xd8, 0xff, 0xd9])],
      },
    ]);
    const descriptors = parseTiffIfdDescriptors(tiff);
    expect(descriptors).toHaveLength(2);
    expect(descriptors[0]?.unsupportedReason).toBeUndefined();
    expect(descriptors[1]?.unsupportedReason).toMatch(/JPEG/i);

    const adapter = new TiffDocumentAdapter();
    const info = await adapter.load(
      { fileName: "mixed.tif", mimeType: "image/tiff", bytes: tiff },
      {},
    );
    expect(info.pageCount).toBe(2);
    expect(info.warnings?.[0]).toMatch(/JPEG/i);
  });

  it("#1145 un-premultiplies associated alpha so ExtraSamples=1 and 2 composite identically on white", async () => {
    const assoc = buildTiff([
      {
        width: 2,
        height: 1,
        bitsPerSample: [8, 8, 8, 8],
        samplesPerPixel: 4,
        extraSamples: 1,
        chunks: [new Uint8Array([128, 0, 0, 128, 0, 0, 0, 0])],
      },
    ]);
    const unassoc = buildTiff([
      {
        width: 2,
        height: 1,
        bitsPerSample: [8, 8, 8, 8],
        samplesPerPixel: 4,
        extraSamples: 2,
        chunks: [new Uint8Array([255, 0, 0, 128, 0, 0, 0, 0])],
      },
    ]);
    const [pA] = await parseTiffIfdsAsync(assoc);
    const [pB] = await parseTiffIfdsAsync(unassoc);
    expect(pA && pB).toBeTruthy();
    if (!pA || !pB) return;
    expect(compositeOnWhite(pA.rgba)).toEqual(compositeOnWhite(pB.rgba));
    expect(pA.rgba[3]).toBe(128);
    expect(pA.rgba[7]).toBe(0);
  });

  it("#1144 decodes 1-bit palette TIFF using ColorMap while preserving bilevel B&W", async () => {
    const pal = buildTiff([
      {
        width: 8,
        height: 1,
        photometric: 3,
        bitsPerSample: [1],
        samplesPerPixel: 1,
        colorMap: [65535, 0, 0, 0, 0, 65535],
        chunks: [new Uint8Array([0x80])],
      },
    ]);
    const [pPal] = await parseTiffIfdsAsync(pal);
    expect(Array.from(pPal?.rgba.subarray(0, 8) ?? [])).toEqual([0, 0, 255, 255, 255, 0, 0, 255]);

    const bw = buildTiff([
      {
        width: 8,
        height: 1,
        photometric: 1,
        bitsPerSample: [1],
        samplesPerPixel: 1,
        chunks: [new Uint8Array([0x80])],
      },
    ]);
    const [pBw] = await parseTiffIfdsAsync(bw);
    expect(Array.from(pBw?.rgba.subarray(0, 8) ?? [])).toEqual([255, 255, 255, 255, 0, 0, 0, 255]);
  });

  it("#1143 matches pixels between FillOrder 1 and FillOrder 2 for uncompressed TIFF", async () => {
    const raw = new Uint8Array([10, 20, 30, 7, 11, 90]);
    const t1 = buildTiff([
      {
        width: 2,
        height: 1,
        bitsPerSample: [8, 8, 8],
        samplesPerPixel: 3,
        fillOrder: 1,
        chunks: [raw],
      },
    ]);
    const t2 = buildTiff([
      {
        width: 2,
        height: 1,
        bitsPerSample: [8, 8, 8],
        samplesPerPixel: 3,
        fillOrder: 2,
        chunks: [reverseBitOrderBytes(raw)],
      },
    ]);
    const [p1] = await parseTiffIfdsAsync(t1);
    const [p2] = await parseTiffIfdsAsync(t2);
    expect(p2?.rgba).toEqual(p1?.rgba);
  });

  it("#1142 restores horizontal predictor per plane for planar-separate RGB", async () => {
    const diff = new Uint8Array([10, 10, 10, 5, 10, 10, 90, 0, 0]);
    const tiff = buildTiff([
      {
        width: 3,
        height: 1,
        bitsPerSample: [8, 8, 8],
        samplesPerPixel: 3,
        planarConfiguration: 2,
        predictor: 2,
        chunks: [diff.subarray(0, 3), diff.subarray(3, 6), diff.subarray(6, 9)],
      },
    ]);
    const [p] = await parseTiffIfdsAsync(tiff);
    expect(Array.from(p?.rgba ?? [])).toEqual([10, 5, 90, 255, 20, 15, 90, 255, 30, 25, 90, 255]);
  });

  it("#1141 combines planar-separate RGB tiles across all color channels", async () => {
    const tiff = buildTiff([
      {
        width: 4,
        height: 2,
        bitsPerSample: [8, 8, 8],
        samplesPerPixel: 3,
        planarConfiguration: 2,
        tileWidth: 2,
        tileLength: 2,
        chunks: [
          new Uint8Array([10, 10, 10, 10]),
          new Uint8Array([30, 30, 30, 30]),
          new Uint8Array([20, 20, 20, 20]),
          new Uint8Array([40, 40, 40, 40]),
          new Uint8Array([90, 90, 90, 90]),
          new Uint8Array([110, 110, 110, 110]),
        ],
      },
    ]);
    const [p] = await parseTiffIfdsAsync(tiff);
    expect(Array.from(p?.rgba.subarray(0, 4) ?? [])).toEqual([10, 20, 90, 255]);
    expect(Array.from(p?.rgba.subarray(8, 12) ?? [])).toEqual([30, 40, 110, 255]);
  });
});

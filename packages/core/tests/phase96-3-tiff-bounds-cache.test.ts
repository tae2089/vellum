import { describe, expect, it } from "vitest";
import {
  decodeTiffPageDescriptor,
  MAX_TIFF_CACHE_PAGES,
  parseTiffIfdDescriptors,
  TiffDocumentAdapter,
  type TiffPageDescriptor,
} from "../src/adapters/tiff-adapter.js";
import {
  MAX_TIFF_PAGE_BYTES,
  MAX_TIFF_SAMPLES_PER_PIXEL,
  MAX_TIFF_TILE_COUNT,
  MAX_TIFF_TOTAL_BYTES,
} from "../src/adapters/tiff-bounds.js";
import { decodeTiffRgbaAsync, decodeTiffRgbaSync } from "../src/adapters/tiff-tiles.js";
import { VellumError } from "../src/errors.js";

interface TagSpec {
  tag: number;
  type: number;
  count?: number;
  values: number[];
  rawOffset?: number;
}

function encodeTagData(type: number, values: number[]): Uint8Array {
  const elemSize = type === 3 ? 2 : type === 4 ? 4 : 1;
  const buf = new Uint8Array(values.length * elemSize);
  const dv = new DataView(buf.buffer);
  for (let i = 0; i < values.length; i++) {
    const v = values[i] ?? 0;
    if (elemSize === 4) dv.setUint32(i * 4, v, true);
    else if (elemSize === 2) dv.setUint16(i * 2, v, true);
    else buf[i] = v & 0xff;
  }
  return buf;
}

function writeIfdEntry(
  ifd: Uint8Array,
  idv: DataView,
  offset: number,
  t: TagSpec,
  payloadOff: number,
  outOfLineOff: number,
): void {
  const count = t.count ?? t.values.length;
  const elemSize = t.type === 3 ? 2 : t.type === 4 ? 4 : 1;
  idv.setUint16(offset, t.tag, true);
  idv.setUint16(offset + 2, t.type, true);
  idv.setUint32(offset + 4, count, true);
  if (t.rawOffset !== undefined) {
    idv.setUint32(offset + 8, t.rawOffset, true);
  } else if (t.tag === 273 && t.values.length === 1 && t.values[0] === -1) {
    idv.setUint32(offset + 8, payloadOff, true);
  } else if (count * elemSize <= 4) {
    ifd.set(encodeTagData(t.type, t.values), offset + 8);
  } else {
    idv.setUint32(offset + 8, outOfLineOff, true);
  }
}

/** Builds a synthetic multi-page little-endian TIFF without allocating huge pixel buffers. */
function buildSyntheticTiff(pages: Array<{ tags: TagSpec[]; payload?: Uint8Array }>): Uint8Array {
  const parts: Uint8Array[] = [];
  let cursor = 8;
  const header = new Uint8Array(8);
  const hdv = new DataView(header.buffer);
  header.set([0x49, 0x49, 0x2a, 0x00], 0);
  parts.push(header);
  const push = (data: Uint8Array): number => {
    const off = cursor;
    parts.push(data);
    cursor += data.byteLength;
    return off;
  };
  let prevNext: { buf: Uint8Array; off: number } | null = null;
  for (let pi = 0; pi < pages.length; pi++) {
    const page = pages[pi];
    if (!page) continue;
    const payloadOff = page.payload ? push(page.payload) : 8;
    const tags = [...page.tags].sort((a, b) => a.tag - b.tag);
    const outOfLine = tags.map((t) => {
      if (t.rawOffset !== undefined) return t.rawOffset;
      const elemSize = t.type === 3 ? 2 : t.type === 4 ? 4 : 1;
      const count = t.count ?? t.values.length;
      if (count * elemSize <= 4 || t.values.length === 0) return 0;
      return push(encodeTagData(t.type, t.values));
    });
    const ifdOff = cursor;
    if (pi === 0) hdv.setUint32(4, ifdOff, true);
    if (prevNext) new DataView(prevNext.buf.buffer).setUint32(prevNext.off, ifdOff, true);
    const ifd = new Uint8Array(2 + tags.length * 12 + 4);
    const idv = new DataView(ifd.buffer);
    idv.setUint16(0, tags.length, true);
    tags.forEach((t, i) => {
      writeIfdEntry(ifd, idv, 2 + i * 12, t, payloadOff, outOfLine[i] ?? 0);
    });
    prevNext = { buf: ifd, off: 2 + tags.length * 12 };
    push(ifd);
  }
  const out = new Uint8Array(cursor);
  let pos = 0;
  for (const part of parts) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  return out;
}

function baseHeaderTags(opts: {
  width: number;
  height: number;
  photometric?: number;
  bps?: number[];
  spp?: number;
  compression?: number;
  rowsPerStrip?: number;
  stripOffsets?: number[];
  stripCounts?: number[];
  tileWidth?: number;
  tileLength?: number;
  tileOffsets?: number[];
  tileCounts?: number[];
  extraTags?: TagSpec[];
}): TagSpec[] {
  const tags: TagSpec[] = [
    { tag: 256, type: 4, values: [opts.width] },
    { tag: 257, type: 4, values: [opts.height] },
    { tag: 258, type: 3, values: opts.bps ?? [8] },
    { tag: 259, type: 3, values: [opts.compression ?? 1] },
    { tag: 262, type: 3, values: [opts.photometric ?? 2] },
    { tag: 277, type: 3, values: [opts.spp ?? 3] },
  ];
  if (opts.tileWidth !== undefined) tags.push({ tag: 322, type: 4, values: [opts.tileWidth] });
  if (opts.tileLength !== undefined) tags.push({ tag: 323, type: 4, values: [opts.tileLength] });
  if (opts.tileOffsets !== undefined) tags.push({ tag: 324, type: 4, values: opts.tileOffsets });
  if (opts.tileCounts !== undefined) tags.push({ tag: 325, type: 4, values: opts.tileCounts });
  if (opts.tileWidth === undefined && opts.tileOffsets === undefined) {
    if (opts.rowsPerStrip !== undefined) {
      tags.push({ tag: 278, type: 4, values: [opts.rowsPerStrip] });
    }
    tags.push({ tag: 273, type: 4, values: opts.stripOffsets ?? [8] });
    tags.push({ tag: 279, type: 4, values: opts.stripCounts ?? [1] });
  }
  if (opts.extraTags) tags.push(...opts.extraTags);
  return tags;
}

function expectVellumError(fn: () => unknown, code?: VellumError["code"]): void {
  try {
    fn();
    throw new Error("Expected VellumError to be thrown");
  } catch (err) {
    expect(err).toBeInstanceOf(VellumError);
    if (code) expect((err as VellumError).code).toBe(code);
  }
}

describe("Phase 96-3 #1294: TIFF pre-allocation bounds validation", () => {
  it("restricts SamplesPerPixel to supported channel counts per photometric", () => {
    expect(MAX_TIFF_SAMPLES_PER_PIXEL).toBe(4);
    // Valid boundary maxima
    expect(() =>
      parseTiffIfdDescriptors(
        buildSyntheticTiff([
          { tags: baseHeaderTags({ width: 1, height: 1, photometric: 1, spp: 2, bps: [8, 8] }) },
        ]),
      ),
    ).not.toThrow();
    expect(() =>
      parseTiffIfdDescriptors(
        buildSyntheticTiff([
          {
            tags: baseHeaderTags({
              width: 1,
              height: 1,
              photometric: 2,
              spp: 4,
              bps: [8, 8, 8, 8],
            }),
          },
        ]),
      ),
    ).not.toThrow();
    expect(() =>
      parseTiffIfdDescriptors(
        buildSyntheticTiff([
          {
            tags: baseHeaderTags({
              width: 1,
              height: 1,
              photometric: 5,
              spp: 4,
              bps: [8, 8, 8, 8],
            }),
          },
        ]),
      ),
    ).not.toThrow();

    // Unsupported / over-limit values fail closed
    const badCases: Array<{
      photometric: number;
      spp: number;
      bps: number[];
      compression?: number;
      code: VellumError["code"];
    }> = [
      { photometric: 1, spp: 0, bps: [8], code: "UNSUPPORTED_FORMAT" },
      { photometric: 1, spp: 3, bps: [8, 8, 8], code: "UNSUPPORTED_FORMAT" },
      { photometric: 3, spp: 2, bps: [8, 8], code: "UNSUPPORTED_FORMAT" },
      { photometric: 2, spp: 2, bps: [8, 8], code: "UNSUPPORTED_FORMAT" },
      { photometric: 2, spp: 5, bps: [8], code: "UNSUPPORTED_FORMAT" },
      { photometric: 5, spp: 3, bps: [8], code: "DOCUMENT_OPEN_FAILED" },
      { photometric: 5, spp: 5, bps: [8], code: "UNSUPPORTED_FORMAT" },
      { photometric: 1, spp: 2, bps: [1], code: "UNSUPPORTED_FORMAT" },
      { photometric: 2, spp: 99, bps: [8], compression: 7, code: "UNSUPPORTED_FORMAT" },
    ];
    for (const c of badCases) {
      const tiff = buildSyntheticTiff([
        {
          tags: baseHeaderTags({
            width: 1,
            height: 1,
            photometric: c.photometric,
            spp: c.spp,
            bps: c.bps,
            compression: c.compression,
          }),
        },
      ]);
      expectVellumError(() => parseTiffIfdDescriptors(tiff), c.code);
    }
  });

  it("enforces width * height * channels * bytesPerSample budget and overflow checks", async () => {
    // Exactly MAX_TIFF_PAGE_BYTES (128 MiB): 4096 * 4096 * 4ch * 2B = 134,217,728 B
    // Note: 16,777,216 px is well below MAX_TIFF_PAGE_PIXELS (64M).
    const atLimit = buildSyntheticTiff([
      {
        tags: baseHeaderTags({
          width: 4096,
          height: 4096,
          photometric: 2,
          spp: 4,
          bps: [16, 16, 16, 16],
        }),
      },
    ]);
    const [desc] = parseTiffIfdDescriptors(atLimit);
    expect(desc?.expectedBytes).toBe(MAX_TIFF_PAGE_BYTES);

    // Just over MAX_TIFF_PAGE_BYTES (still well below 64M pixels)
    const overLimit = buildSyntheticTiff([
      {
        tags: baseHeaderTags({
          width: 4096,
          height: 4097,
          photometric: 2,
          spp: 4,
          bps: [16, 16, 16, 16],
        }),
      },
    ]);
    expectVellumError(() => parseTiffIfdDescriptors(overLimit), "DOCUMENT_OPEN_FAILED");

    // Cumulative total budget: 2 * 128 MiB = 256 MiB passes; +3 bytes fails
    const page128 = {
      tags: baseHeaderTags({
        width: 4096,
        height: 4096,
        photometric: 2,
        spp: 4,
        bps: [16, 16, 16, 16],
      }),
    };
    const twoPages = buildSyntheticTiff([page128, page128]);
    const twoDescs = parseTiffIfdDescriptors(twoPages);
    expect((twoDescs[0]?.expectedBytes ?? 0) + (twoDescs[1]?.expectedBytes ?? 0)).toBe(
      MAX_TIFF_TOTAL_BYTES,
    );
    const overTotal = buildSyntheticTiff([
      page128,
      page128,
      { tags: baseHeaderTags({ width: 1, height: 1, photometric: 2, spp: 3, bps: [8, 8, 8] }) },
    ]);
    expectVellumError(() => parseTiffIfdDescriptors(overTotal), "DOCUMENT_OPEN_FAILED");

    // Integer overflow dimensions
    const overflow = buildSyntheticTiff([
      { tags: baseHeaderTags({ width: 0x7fffffff, height: 0x7fffffff, spp: 4, bps: [16] }) },
    ]);
    expectVellumError(() => parseTiffIfdDescriptors(overflow), "DOCUMENT_OPEN_FAILED");

    // Direct decoder call with tampered descriptor also fails before allocating
    const tampered: TiffPageDescriptor = {
      width: 4096,
      height: 4097,
      orientation: 1,
      compression: 1,
      predictor: 1,
      photometric: 2,
      planarConfiguration: 1,
      samplesPerPixel: 4,
      bitsPerSample: 16,
      offsets: [0],
      counts: [1],
      expectedBytes: 4096 * 4097 * 4 * 2,
      littleEndian: true,
    };
    expectVellumError(
      () => decodeTiffRgbaSync(new Uint8Array(16), tampered),
      "DOCUMENT_OPEN_FAILED",
    );
    await expect(
      decodeTiffRgbaAsync(new Uint8Array(16), { ...tampered, compression: 8 }),
    ).rejects.toBeInstanceOf(VellumError);
  });

  it("validates tile dimensions, count, and tag counts against image bounds", () => {
    // 256x256 tile on 256x256 image passes; 257 fails
    const tileOk = buildSyntheticTiff([
      {
        tags: baseHeaderTags({
          width: 256,
          height: 256,
          tileWidth: 256,
          tileLength: 256,
          tileOffsets: [8],
          tileCounts: [1],
        }),
      },
    ]);
    expect(parseTiffIfdDescriptors(tileOk)).toHaveLength(1);
    const tileOver = buildSyntheticTiff([
      {
        tags: baseHeaderTags({
          width: 256,
          height: 256,
          tileWidth: 257,
          tileLength: 256,
          tileOffsets: [8],
          tileCounts: [1],
        }),
      },
    ]);
    expectVellumError(() => parseTiffIfdDescriptors(tileOver), "DOCUMENT_OPEN_FAILED");

    // Tile count boundary: MAX_TIFF_TILE_COUNT (65536) passes; 65537 fails
    const tileCountOk = buildSyntheticTiff([
      {
        tags: baseHeaderTags({
          width: MAX_TIFF_TILE_COUNT,
          height: 1,
          photometric: 1,
          spp: 1,
          bps: [8],
          tileWidth: 1,
          tileLength: 1,
          tileOffsets: [8],
          tileCounts: [1],
        }),
      },
    ]);
    expect(parseTiffIfdDescriptors(tileCountOk)).toHaveLength(1);
    const tileCountOver = buildSyntheticTiff([
      {
        tags: baseHeaderTags({
          width: MAX_TIFF_TILE_COUNT + 1,
          height: 1,
          photometric: 1,
          spp: 1,
          bps: [8],
          tileWidth: 1,
          tileLength: 1,
          tileOffsets: [8],
          tileCounts: [1],
        }),
      },
    ]);
    expectVellumError(() => parseTiffIfdDescriptors(tileCountOver), "DOCUMENT_OPEN_FAILED");

    // Zero tile dimension rejected
    const zeroTile = buildSyntheticTiff([
      {
        tags: baseHeaderTags({
          width: 16,
          height: 16,
          tileWidth: 0,
          tileLength: 16,
          tileOffsets: [8],
          tileCounts: [1],
        }),
      },
    ]);
    expectVellumError(() => parseTiffIfdDescriptors(zeroTile), "DOCUMENT_OPEN_FAILED");

    // Tile offset tag count exceeding expected tile count (2) rejected
    const extraTileOff = buildSyntheticTiff([
      {
        tags: baseHeaderTags({
          width: 4,
          height: 2,
          tileWidth: 2,
          tileLength: 2,
          tileOffsets: [8, 10, 12],
          tileCounts: [1, 1],
        }),
      },
    ]);
    expectVellumError(() => parseTiffIfdDescriptors(extraTileOff), "DOCUMENT_OPEN_FAILED");
  });

  it("validates tag value counts, overflow, and file bounds", () => {
    // Overflow count * elemSize
    const countOverflow = buildSyntheticTiff([
      {
        tags: baseHeaderTags({
          width: 2,
          height: 2,
          extraTags: [{ tag: 320, type: 3, count: 0xffffffff, values: [], rawOffset: 8 }],
        }),
      },
    ]);
    expectVellumError(() => parseTiffIfdDescriptors(countOverflow), "DOCUMENT_OPEN_FAILED");

    // Out-of-bounds value array pointer
    const oobTag = buildSyntheticTiff([
      {
        tags: baseHeaderTags({
          width: 2,
          height: 2,
          extraTags: [{ tag: 320, type: 3, count: 6, values: [], rawOffset: 5000 }],
        }),
      },
    ]);
    expectVellumError(() => parseTiffIfdDescriptors(oobTag), "DOCUMENT_OPEN_FAILED");

    // Scalar tag with count 2
    const badScalar = buildSyntheticTiff([
      {
        tags: baseHeaderTags({
          width: 2,
          height: 2,
          extraTags: [{ tag: 256, type: 4, count: 2, values: [2, 2] }],
        }),
      },
    ]);
    expectVellumError(() => parseTiffIfdDescriptors(badScalar), "DOCUMENT_OPEN_FAILED");

    // 1-bit ColorMap boundary: 6 passes, 7 fails
    const cmapOk = buildSyntheticTiff([
      {
        tags: baseHeaderTags({
          width: 8,
          height: 1,
          photometric: 3,
          spp: 1,
          bps: [1],
          extraTags: [{ tag: 320, type: 3, values: [0, 0, 0, 65535, 65535, 65535] }],
        }),
      },
    ]);
    expect(parseTiffIfdDescriptors(cmapOk)).toHaveLength(1);
    const cmapOver = buildSyntheticTiff([
      {
        tags: baseHeaderTags({
          width: 8,
          height: 1,
          photometric: 3,
          spp: 1,
          bps: [1],
          extraTags: [{ tag: 320, type: 3, values: [0, 0, 0, 0, 65535, 65535, 65535] }],
        }),
      },
    ]);
    expectVellumError(() => parseTiffIfdDescriptors(cmapOver), "DOCUMENT_OPEN_FAILED");

    // BitsPerSample count mismatch
    const bpsMismatch = buildSyntheticTiff([
      { tags: baseHeaderTags({ width: 2, height: 1, photometric: 2, spp: 3, bps: [8, 8] }) },
    ]);
    expectVellumError(() => parseTiffIfdDescriptors(bpsMismatch), "DOCUMENT_OPEN_FAILED");

    // ExtraSamples count boundary: 4 passes, 5 fails
    const extraOk = buildSyntheticTiff([
      {
        tags: baseHeaderTags({
          width: 2,
          height: 1,
          extraTags: [{ tag: 338, type: 3, values: [0, 0, 0, 0] }],
        }),
      },
    ]);
    expect(parseTiffIfdDescriptors(extraOk)).toHaveLength(1);
    const extraOver = buildSyntheticTiff([
      {
        tags: baseHeaderTags({
          width: 2,
          height: 1,
          extraTags: [{ tag: 338, type: 3, values: [0, 0, 0, 0, 0] }],
        }),
      },
    ]);
    expectVellumError(() => parseTiffIfdDescriptors(extraOver), "DOCUMENT_OPEN_FAILED");

    // StripOffsets count exceeding explicit RowsPerStrip count (2)
    const stripOver = buildSyntheticTiff([
      {
        tags: baseHeaderTags({
          width: 2,
          height: 4,
          rowsPerStrip: 2,
          stripOffsets: [8, 10, 12],
          stripCounts: [1, 1],
        }),
      },
    ]);
    expectVellumError(() => parseTiffIfdDescriptors(stripOver), "DOCUMENT_OPEN_FAILED");

    // Unsupported field type (12 = DOUBLE)
    const badType = buildSyntheticTiff([
      {
        tags: baseHeaderTags({
          width: 2,
          height: 2,
          extraTags: [{ tag: 320, type: 12, count: 1, values: [], rawOffset: 8 }],
        }),
      },
    ]);
    expectVellumError(() => parseTiffIfdDescriptors(badType), "DOCUMENT_OPEN_FAILED");
  });
});

function buildMarkerPageRgb(docId: number, pageIndex: number, w: number, h: number): Uint8Array {
  const rgb = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      rgb[i] = (docId === 1 ? 200 : 20) + ((x * 7 + pageIndex * 3) & 0x1f);
      rgb[i + 1] = (docId === 1 ? 30 : 210) + ((y * 11 + pageIndex * 5) & 0x1f);
      rgb[i + 2] = (docId === 1 ? 40 : 180) + ((pageIndex * 9 + x + y) & 0x2f);
    }
  }
  return rgb;
}

function buildMarkerMultiPageTiff(docId: number, pageCount: number, w: number, h: number) {
  const expected: Uint8ClampedArray[] = [];
  const pages = Array.from({ length: pageCount }, (_, p) => {
    const rgb = buildMarkerPageRgb(docId, p, w, h);
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      rgba[i * 4] = rgb[i * 3] ?? 0;
      rgba[i * 4 + 1] = rgb[i * 3 + 1] ?? 0;
      rgba[i * 4 + 2] = rgb[i * 3 + 2] ?? 0;
      rgba[i * 4 + 3] = 255;
    }
    expected.push(rgba);
    return {
      payload: rgb,
      tags: baseHeaderTags({
        width: w,
        height: h,
        photometric: 2,
        spp: 3,
        bps: [8, 8, 8],
        stripOffsets: [-1],
        stripCounts: [rgb.byteLength],
      }),
    };
  });
  return { bytes: buildSyntheticTiff(pages), expected };
}

function installCanvasMocks() {
  const globals = globalThis as unknown as Record<string, unknown>;
  const prevDoc = globals.document;
  const prevImageData = globals.ImageData;
  class FakeImageData {
    data: Uint8ClampedArray;
    width: number;
    height: number;
    constructor(data: Uint8ClampedArray, width: number, height: number) {
      this.data = data;
      this.width = width;
      this.height = height;
    }
  }
  globals.ImageData = FakeImageData;
  globals.document = {
    createElement: () => {
      let last: Uint8ClampedArray | null = null;
      return {
        width: 0,
        height: 0,
        getContext: () => ({
          putImageData: (img: FakeImageData) => {
            last = new Uint8ClampedArray(img.data);
          },
          getLast: () => last,
        }),
      };
    },
  };
  return () => {
    globals.document = prevDoc;
    globals.ImageData = prevImageData;
  };
}

function createCaptureCanvas() {
  let captured: Uint8ClampedArray | null = null;
  const canvas = {
    width: 0,
    height: 0,
    style: { width: "", height: "" },
    getContext: () => ({
      save: () => {},
      translate: () => {},
      rotate: () => {},
      restore: () => {},
      drawImage: (src: { getContext: () => { getLast: () => Uint8ClampedArray | null } }) => {
        captured = src.getContext().getLast();
      },
    }),
  } as unknown as HTMLCanvasElement;
  return { canvas, getPixels: () => captured };
}

describe("Phase 96-3 #1140: multi-page TIFF document-swap decode cache isolation", () => {
  it("never leaks cached pixels across document swap, reorder, or LRU eviction + reload", async () => {
    const restore = installCanvasMocks();
    try {
      const pageCount = MAX_TIFF_CACHE_PAGES + 4;
      const w = 4;
      const h = 2;
      const doc1 = buildMarkerMultiPageTiff(1, pageCount, w, h);
      const doc2 = buildMarkerMultiPageTiff(2, pageCount, w, h);
      expect(doc1.expected[0]).not.toEqual(doc2.expected[0]);

      const adapter = new TiffDocumentAdapter();
      const target = createCaptureCanvas();

      // 1. Open doc1 and populate cache across several pages
      const info1 = await adapter.load(
        { fileName: "doc1.tif", mimeType: "image/tiff", bytes: doc1.bytes },
        {},
      );
      expect(info1.pageCount).toBe(pageCount);
      for (const idx of [0, 1, 5, 10, pageCount - 1]) {
        await adapter.renderPage(idx, target.canvas, { scale: 1, devicePixelRatio: 1 });
        expect(target.getPixels()).toEqual(doc1.expected[idx]);
      }
      expect(adapter.cachedPageCount).toBe(5);

      // 2. Open doc2 (same page count & dimensions) on the SAME adapter instance
      const info2 = await adapter.load(
        { fileName: "doc2.tif", mimeType: "image/tiff", bytes: doc2.bytes },
        {},
      );
      expect(info2.pageCount).toBe(pageCount);
      expect(adapter.cachedPageCount).toBe(0);

      for (const idx of [0, 1, 5, 10, pageCount - 1]) {
        await adapter.renderPage(idx, target.canvas, { scale: 1, devicePixelRatio: 1 });
        expect(target.getPixels()).toEqual(doc2.expected[idx]);
      }

      // 3. Reorder repeated lookups on doc2
      for (const idx of [pageCount - 1, 0, 5, 1, 10, 5, 0, pageCount - 1]) {
        await adapter.renderPage(idx, target.canvas, { scale: 1, devicePixelRatio: 1 });
        expect(target.getPixels()).toEqual(doc2.expected[idx]);
      }

      // 4. Trigger LRU eviction by reading all pages (20 > MAX_TIFF_CACHE_PAGES=16)
      for (let idx = 0; idx < pageCount; idx++) {
        await adapter.renderPage(idx, target.canvas, { scale: 1, devicePixelRatio: 1 });
        expect(target.getPixels()).toEqual(doc2.expected[idx]);
      }
      expect(adapter.cachedPageCount).toBe(MAX_TIFF_CACHE_PAGES);

      // 5. Reload evicted pages (0..3) and verify doc2 pixels still match exactly
      for (const idx of [0, 1, 2, 3]) {
        await adapter.renderPage(idx, target.canvas, { scale: 1, devicePixelRatio: 1 });
        expect(target.getPixels()).toEqual(doc2.expected[idx]);
      }

      // 6. Verify failed load of invalid TIFF preserves active doc2 state and pixels
      const badTiff = buildSyntheticTiff([
        { tags: baseHeaderTags({ width: 4, height: 2, spp: 5, bps: [8] }) },
      ]);
      await expect(
        adapter.load({ fileName: "bad.tif", mimeType: "image/tiff", bytes: badTiff }, {}),
      ).rejects.toBeInstanceOf(VellumError);
      await adapter.renderPage(0, target.canvas, { scale: 1, devicePixelRatio: 1 });
      expect(target.getPixels()).toEqual(doc2.expected[0]);

      // Sanity check direct descriptor decode parity
      const [desc2] = parseTiffIfdDescriptors(doc2.bytes);
      expect(desc2).toBeTruthy();
      if (desc2) {
        expect(decodeTiffPageDescriptor(doc2.bytes, desc2, 0).rgba).toEqual(doc2.expected[0]);
      }
    } finally {
      restore();
    }
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  decodeTiffPageDescriptor,
  parseTiffIfdDescriptors,
  parseTiffIfdsAsync,
  resolveTiffDisplaySize,
  TiffDocumentAdapter,
} from "../src/adapters/tiff-adapter.js";
import {
  MAX_TIFF_IFD_ENTRIES,
  MAX_TIFF_IFDS,
  readTiffDirectory,
} from "../src/adapters/tiff-ifd.js";
import { documentWarnings } from "../src/document-warnings.js";
import { VellumError } from "../src/errors.js";

interface TagEntrySpec {
  tag: number;
  type: number;
  count?: number;
  data: Uint8Array;
  rawOffset?: number;
}

interface PageSpec {
  width: number;
  height: number;
  compression?: number;
  photometric?: number;
  bps?: number[];
  spp?: number;
  orientation?: number;
  newSubfileType?: number;
  extraSamples?: number;
  xRes?: [number, number];
  yRes?: [number, number];
  resUnit?: number;
  extraTags?: TagEntrySpec[];
  pixels?: Uint8Array;
}

function encodeU16(v: number, le = true): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, v, le);
  return b;
}

function encodeU32(v: number, le = true): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v, le);
  return b;
}

function encodeU16Arr(vals: number[], le = true): Uint8Array {
  const b = new Uint8Array(vals.length * 2);
  const dv = new DataView(b.buffer);
  vals.forEach((v, i) => {
    dv.setUint16(i * 2, v, le);
  });
  return b;
}

function encodeRational(num: number, den: number, le = true): Uint8Array {
  const b = new Uint8Array(8);
  const dv = new DataView(b.buffer);
  dv.setUint32(0, num, le);
  dv.setUint32(4, den, le);
  return b;
}

function buildIfdEntries(p: PageSpec, stripOff: number, stripLen: number, le = true) {
  const bps = p.bps ?? [8];
  const entries: TagEntrySpec[] = [
    { tag: 256, type: 4, count: 1, data: encodeU32(p.width, le) },
    { tag: 257, type: 4, count: 1, data: encodeU32(p.height, le) },
    { tag: 258, type: 3, count: bps.length, data: encodeU16Arr(bps, le) },
    { tag: 259, type: 3, count: 1, data: encodeU16(p.compression ?? 1, le) },
    { tag: 262, type: 3, count: 1, data: encodeU16(p.photometric ?? 2, le) },
    { tag: 273, type: 4, count: 1, data: encodeU32(stripOff, le) },
    { tag: 277, type: 3, count: 1, data: encodeU16(p.spp ?? 3, le) },
    { tag: 278, type: 4, count: 1, data: encodeU32(p.height, le) },
    { tag: 279, type: 4, count: 1, data: encodeU32(stripLen, le) },
  ];
  if (p.newSubfileType !== undefined) {
    entries.push({ tag: 254, type: 4, count: 1, data: encodeU32(p.newSubfileType, le) });
  }
  if (p.orientation !== undefined) {
    entries.push({ tag: 274, type: 3, count: 1, data: encodeU16(p.orientation, le) });
  }
  if (p.xRes) {
    entries.push({ tag: 282, type: 5, count: 1, data: encodeRational(p.xRes[0], p.xRes[1], le) });
  }
  if (p.yRes) {
    entries.push({ tag: 283, type: 5, count: 1, data: encodeRational(p.yRes[0], p.yRes[1], le) });
  }
  if (p.resUnit !== undefined) {
    entries.push({ tag: 296, type: 3, count: 1, data: encodeU16(p.resUnit, le) });
  }
  if (p.extraSamples !== undefined) {
    entries.push({ tag: 338, type: 3, count: 1, data: encodeU16(p.extraSamples, le) });
  }
  if (p.extraTags) entries.push(...p.extraTags);
  return entries.sort((a, b) => a.tag - b.tag);
}

function buildTiff(pages: PageSpec[], littleEndian = true): Uint8Array {
  const parts: Uint8Array[] = [];
  let cursor = 8;
  const header = new Uint8Array(8);
  const hdv = new DataView(header.buffer);
  header.set(littleEndian ? [0x49, 0x49, 0x2a, 0x00] : [0x4d, 0x4d, 0x00, 0x2a], 0);
  parts.push(header);
  const push = (data: Uint8Array): number => {
    const off = cursor;
    parts.push(data);
    cursor += data.byteLength;
    return off;
  };
  let prevNext: { buf: Uint8Array; off: number } | null = null;
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    if (!page) continue;
    const pixels =
      page.pixels ?? new Uint8Array(Math.max(1, page.width * page.height * (page.spp ?? 3)));
    const stripOff = push(pixels);
    const entries = buildIfdEntries(page, stripOff, pixels.byteLength, littleEndian);
    const outOfLine = entries.map((e) => {
      if (e.rawOffset !== undefined) return e.rawOffset;
      return e.data.byteLength > 4 ? push(e.data) : 0;
    });
    const ifdOff = cursor;
    if (i === 0) hdv.setUint32(4, ifdOff, littleEndian);
    if (prevNext) new DataView(prevNext.buf.buffer).setUint32(prevNext.off, ifdOff, littleEndian);
    const ifd = new Uint8Array(2 + entries.length * 12 + 4);
    const idv = new DataView(ifd.buffer);
    idv.setUint16(0, entries.length, littleEndian);
    entries.forEach((e, idx) => {
      const off = 2 + idx * 12;
      idv.setUint16(off, e.tag, littleEndian);
      idv.setUint16(off + 2, e.type, littleEndian);
      idv.setUint32(off + 4, e.count ?? 1, littleEndian);
      if (e.rawOffset !== undefined) {
        idv.setUint32(off + 8, e.rawOffset, littleEndian);
      } else if (e.data.byteLength <= 4) {
        ifd.set(e.data, off + 8);
      } else {
        idv.setUint32(off + 8, outOfLine[idx] ?? 0, littleEndian);
      }
    });
    prevNext = { buf: ifd, off: 2 + entries.length * 12 };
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

function buildSyntheticIfdChain(
  specs: Array<{ thumbnail?: boolean; extraEntryCount?: number }>,
): Uint8Array {
  const pixelOffset = 8;
  const firstIfd = 12;
  const sizes = specs.map((s) => 2 + (8 + (s.extraEntryCount ?? 0)) * 12 + 4);
  const totalSize = firstIfd + sizes.reduce((a, b) => a + b, 0);
  const bytes = new Uint8Array(totalSize);
  const dv = new DataView(bytes.buffer);
  bytes.set([0x49, 0x49, 0x2a, 0x00], 0);
  dv.setUint32(4, firstIfd, true);
  bytes[pixelOffset] = 0x7f;

  let cursor = firstIfd;
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    const dirSize = sizes[i] ?? 0;
    const entryCount = 8 + (spec?.extraEntryCount ?? 0);
    const tags: Array<[number, number, number]> = [
      [254, 4, spec?.thumbnail ? 1 : 0],
      [256, 4, 1],
      [257, 4, 1],
      [258, 3, 8],
      [259, 3, 1],
      [262, 3, 1],
      [273, 4, pixelOffset],
      [279, 4, 1],
    ];
    dv.setUint16(cursor, entryCount, true);
    for (let t = 0; t < tags.length; t++) {
      const entryOff = cursor + 2 + t * 12;
      const [tag, type, val] = tags[t] as [number, number, number];
      dv.setUint16(entryOff, tag, true);
      dv.setUint16(entryOff + 2, type, true);
      dv.setUint32(entryOff + 4, 1, true);
      dv.setUint32(entryOff + 8, val, true);
    }
    for (let extra = 0; extra < (spec?.extraEntryCount ?? 0); extra++) {
      const entryOff = cursor + 2 + (tags.length + extra) * 12;
      dv.setUint16(entryOff, 40000 + (extra % 1000), true);
      dv.setUint16(entryOff + 2, 4, true);
      dv.setUint32(entryOff + 4, 1, true);
      dv.setUint32(entryOff + 8, extra, true);
    }
    const next = i + 1 < specs.length ? cursor + dirSize : 0;
    dv.setUint32(cursor + dirSize - 4, next, true);
    cursor += dirSize;
  }
  return bytes;
}

function createMockCanvas() {
  const drawCalls: Array<{ x: number; y: number; w: number; h: number }> = [];
  const tempSizes: Array<{ w: number; h: number }> = [];
  const imageDataArgs: Array<{ w: number; h: number }> = [];
  const mainCtx = {
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    fillRect: vi.fn(),
    fillText: vi.fn(),
    fillStyle: "",
    font: "",
    textAlign: "",
    drawImage: (_img: unknown, x: number, y: number, w: number, h: number) => {
      drawCalls.push({ x, y, w, h });
    },
  };
  const tempCtx = {
    putImageData: (img: { width: number; height: number }) => {
      imageDataArgs.push({ w: img.width, h: img.height });
    },
  };
  const canvas = {
    width: 0,
    height: 0,
    style: { width: "", height: "" },
    getContext: () => mainCtx,
  } as unknown as HTMLCanvasElement;
  const origDocument = globalThis.document;
  const origImageData = globalThis.ImageData;
  globalThis.document = {
    createElement: () => {
      const el = { width: 0, height: 0, getContext: () => tempCtx };
      Object.defineProperty(el, "height", {
        get: () => tempSizes[tempSizes.length - 1]?.h ?? 0,
        set: (h: number) => {
          const cur = tempSizes[tempSizes.length - 1];
          if (cur) cur.h = h;
        },
      });
      Object.defineProperty(el, "width", {
        get: () => tempSizes[tempSizes.length - 1]?.w ?? 0,
        set: (w: number) => {
          tempSizes.push({ w, h: 0 });
        },
      });
      return el;
    },
  } as unknown as Document;
  globalThis.ImageData = class {
    constructor(
      public data: Uint8ClampedArray,
      public width: number,
      public height: number,
    ) {}
  } as unknown as typeof ImageData;
  return {
    canvas,
    drawCalls,
    tempSizes,
    imageDataArgs,
    restore: () => {
      globalThis.document = origDocument;
      globalThis.ImageData = origImageData;
    },
  };
}

function expectVellumError(fn: () => unknown, code: VellumError["code"]): void {
  try {
    fn();
    expect.unreachable(`Expected VellumError(${code})`);
  } catch (err) {
    expect(err).toBeInstanceOf(VellumError);
    expect((err as VellumError).code).toBe(code);
  }
}

describe("Phase 104-1: TIFF DPI aspect ratio, ExtraSamples, and IFD caps", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("#1653: XResolution / YResolution aspect ratio & Orientation 274", () => {
    it("scales 16x8 204x98 DPI fax TIFF to ~16x16.7 in page info and renderPage", async () => {
      const tiff = buildTiff([
        {
          width: 16,
          height: 8,
          spp: 1,
          bps: [8],
          photometric: 1,
          xRes: [204, 1],
          yRes: [98, 1],
          resUnit: 2,
          pixels: new Uint8Array(16 * 8).fill(200),
        },
      ]);
      const adapter = new TiffDocumentAdapter();
      const info = await adapter.load(
        { fileName: "fax-204x98.tif", mimeType: "image/tiff", bytes: tiff },
        {},
      );
      expect(info.pages[0]?.width).toBeCloseTo(16, 4);
      expect(info.pages[0]?.height).toBeCloseTo((8 * 204) / 98, 4);

      const mock = createMockCanvas();
      try {
        await adapter.renderPage(0, mock.canvas, { scale: 2, devicePixelRatio: 1 });
        expect(mock.canvas.width).toBe(32);
        expect(mock.canvas.height).toBe(Math.round(((8 * 204) / 98) * 2));
        expect(mock.tempSizes[0]).toEqual({ w: 16, h: 8 });
        expect(mock.imageDataArgs[0]).toEqual({ w: 16, h: 8 });
        expect(mock.drawCalls[0]?.w).toBeCloseTo(32, 3);
        expect(mock.drawCalls[0]?.h).toBeCloseTo(((8 * 204) / 98) * 2, 3);
      } finally {
        mock.restore();
      }
    });

    it("preserves physical aspect ratio for orientation 6 (90 deg) and 8 (270 deg) including cache hits", async () => {
      for (const orientation of [6, 8]) {
        const tiff = buildTiff([
          {
            width: 16,
            height: 8,
            spp: 1,
            bps: [8],
            photometric: 1,
            orientation,
            xRes: [204, 1],
            yRes: [98, 1],
            resUnit: 2,
            pixels: new Uint8Array(16 * 8).fill(120),
          },
        ]);
        const adapter = new TiffDocumentAdapter();
        const info = await adapter.load(
          { fileName: `fax-rot-${orientation}.tif`, mimeType: "image/tiff", bytes: tiff },
          {},
        );
        expect(info.pages[0]?.width).toBeCloseTo((8 * 204) / 98, 4);
        expect(info.pages[0]?.height).toBeCloseTo(16, 4);

        const mock = createMockCanvas();
        try {
          // Render twice to verify cache miss AND cache hit use pixel temp size & DPI draw size.
          await adapter.renderPage(0, mock.canvas, { scale: 2, devicePixelRatio: 1 });
          await adapter.renderPage(0, mock.canvas, { scale: 2, devicePixelRatio: 1 });
          expect(mock.tempSizes).toEqual([
            { w: 8, h: 16 },
            { w: 8, h: 16 },
          ]);
          expect(mock.imageDataArgs).toEqual([
            { w: 8, h: 16 },
            { w: 8, h: 16 },
          ]);
          expect(mock.drawCalls[0]?.w).toBeCloseTo(((8 * 204) / 98) * 2, 3);
          expect(mock.drawCalls[0]?.h).toBeCloseTo(32, 3);
          expect(mock.drawCalls[1]?.w).toBeCloseTo(mock.drawCalls[0]?.w ?? 0, 3);
          expect(mock.drawCalls[1]?.h).toBeCloseTo(mock.drawCalls[0]?.h ?? 0, 3);
        } finally {
          mock.restore();
        }
      }
    });

    it("supports Y > X DPI, centimeter ResolutionUnit=3, big-endian rationals, and viewer rotation", async () => {
      const beTiff = buildTiff(
        [
          {
            width: 8,
            height: 16,
            spp: 1,
            bps: [8],
            photometric: 1,
            xRes: [98, 1],
            yRes: [204, 1],
            resUnit: 3,
            pixels: new Uint8Array(8 * 16).fill(180),
          },
        ],
        false,
      );
      const adapter = new TiffDocumentAdapter();
      const info = await adapter.load(
        { fileName: "be-tall-dpi.tif", mimeType: "image/tiff", bytes: beTiff },
        {},
      );
      expect(info.pages[0]?.width).toBeCloseTo((8 * 204) / 98, 4);
      expect(info.pages[0]?.height).toBeCloseTo(16, 4);

      const mock = createMockCanvas();
      try {
        await adapter.renderPage(0, mock.canvas, { scale: 1, rotation: 90, devicePixelRatio: 1 });
        expect(mock.canvas.width).toBe(16);
        expect(mock.canvas.height).toBe(Math.round((8 * 204) / 98));
      } finally {
        mock.restore();
      }
    });

    it("falls back to pixel aspect ratio when resolution tags are missing, 0, invalid, or extreme", async () => {
      const cases: Array<Partial<PageSpec>> = [
        {},
        { xRes: [0, 1], yRes: [98, 1] },
        { xRes: [204, 0], yRes: [98, 1] },
        { xRes: [204, 1], yRes: [0, 1] },
        { xRes: [10_000, 1], yRes: [1, 1] },
      ];
      for (const res of cases) {
        const tiff = buildTiff([
          {
            width: 16,
            height: 8,
            spp: 1,
            bps: [8],
            photometric: 1,
            pixels: new Uint8Array(16 * 8).fill(90),
            ...res,
          },
        ]);
        const adapter = new TiffDocumentAdapter();
        const info = await adapter.load(
          { fileName: "fallback.tif", mimeType: "image/tiff", bytes: tiff },
          {},
        );
        expect(info.pages[0]?.width).toBe(16);
        expect(info.pages[0]?.height).toBe(8);
      }
      expect(resolveTiffDisplaySize({ width: 16, height: 8, orientation: 1 })).toEqual({
        width: 16,
        height: 8,
      });
    });

    it("applies DPI display dimensions to unsupported-compression placeholder canvases", async () => {
      const tiff = buildTiff([
        {
          width: 16,
          height: 8,
          compression: 7,
          spp: 3,
          bps: [8, 8, 8],
          xRes: [204, 1],
          yRes: [98, 1],
          pixels: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
        },
      ]);
      const adapter = new TiffDocumentAdapter();
      await adapter.load({ fileName: "jpeg-fax.tif", mimeType: "image/tiff", bytes: tiff }, {});
      const mock = createMockCanvas();
      try {
        await adapter.renderPage(0, mock.canvas, { scale: 1, devicePixelRatio: 1 });
        expect(mock.canvas.width).toBe(16);
        expect(mock.canvas.height).toBe(Math.round((8 * 204) / 98));
      } finally {
        mock.restore();
      }
    });
  });

  describe("#1654: ExtraSamples (338) transparency gating", () => {
    it("renders RGB + unspecified ExtraSamples=0 as opaque instead of transparent", async () => {
      const tiff = buildTiff([
        {
          width: 2,
          height: 1,
          photometric: 2,
          spp: 4,
          bps: [8, 8, 8, 8],
          extraSamples: 0,
          pixels: new Uint8Array([255, 0, 0, 0, 0, 255, 0, 0]),
        },
      ]);
      const [asyncPage] = await parseTiffIfdsAsync(tiff);
      const [desc] = parseTiffIfdDescriptors(tiff);
      expect(desc).toBeDefined();
      const syncPage = desc ? decodeTiffPageDescriptor(tiff, desc) : undefined;
      expect(Array.from(asyncPage?.rgba ?? [])).toEqual([255, 0, 0, 255, 0, 255, 0, 255]);
      expect(Array.from(syncPage?.rgba ?? [])).toEqual([255, 0, 0, 255, 0, 255, 0, 255]);
    });

    it("renders RGB + omitted ExtraSamples as opaque", async () => {
      const tiff = buildTiff([
        {
          width: 1,
          height: 1,
          photometric: 2,
          spp: 4,
          bps: [8, 8, 8, 8],
          pixels: new Uint8Array([10, 20, 30, 0]),
        },
      ]);
      const [page] = await parseTiffIfdsAsync(tiff);
      expect(Array.from(page?.rgba ?? [])).toEqual([10, 20, 30, 255]);
    });

    it("preserves alpha for ExtraSamples=1 (associated) and 2 (unassociated) on RGB and grayscale", async () => {
      const rgbUnassoc = buildTiff([
        {
          width: 2,
          height: 1,
          photometric: 2,
          spp: 4,
          bps: [8, 8, 8, 8],
          extraSamples: 2,
          pixels: new Uint8Array([255, 0, 0, 0, 0, 255, 0, 128]),
        },
      ]);
      const [pRgb2] = await parseTiffIfdsAsync(rgbUnassoc);
      expect(Array.from(pRgb2?.rgba ?? [])).toEqual([255, 0, 0, 0, 0, 255, 0, 128]);

      const grayUnspecified = buildTiff([
        {
          width: 2,
          height: 1,
          photometric: 1,
          spp: 2,
          bps: [8, 8],
          extraSamples: 0,
          pixels: new Uint8Array([200, 0, 50, 0]),
        },
      ]);
      const [pGray0] = await parseTiffIfdsAsync(grayUnspecified);
      expect(Array.from(pGray0?.rgba ?? [])).toEqual([200, 200, 200, 255, 50, 50, 50, 255]);

      const grayAssoc = buildTiff([
        {
          width: 1,
          height: 1,
          photometric: 1,
          spp: 2,
          bps: [8, 8],
          extraSamples: 1,
          pixels: new Uint8Array([100, 128]),
        },
      ]);
      const [pGray1] = await parseTiffIfdsAsync(grayAssoc);
      expect(pGray1?.rgba[0]).toBe(199);
      expect(pGray1?.rgba[3]).toBe(128);

      const grayUnassoc = buildTiff([
        {
          width: 1,
          height: 1,
          photometric: 0,
          spp: 2,
          bps: [8, 8],
          extraSamples: 2,
          pixels: new Uint8Array([55, 64]),
        },
      ]);
      const [pGray2] = await parseTiffIfdsAsync(grayUnassoc);
      expect(Array.from(pGray2?.rgba ?? [])).toEqual([200, 200, 200, 64]);
    });

    it("applies the same ExtraSamples rule to 16-bit RGB + extra channel", async () => {
      const rgb16Opaque = buildTiff([
        {
          width: 1,
          height: 1,
          photometric: 2,
          spp: 4,
          bps: [16, 16, 16, 16],
          extraSamples: 0,
          pixels: new Uint8Array([0, 0xff, 0, 0x00, 0, 0x40, 0, 0x00]),
        },
      ]);
      const [p16Opaque] = await parseTiffIfdsAsync(rgb16Opaque);
      expect(Array.from(p16Opaque?.rgba ?? [])).toEqual([255, 0, 64, 255]);

      const rgb16Alpha = buildTiff([
        {
          width: 1,
          height: 1,
          photometric: 2,
          spp: 4,
          bps: [16, 16, 16, 16],
          extraSamples: 2,
          pixels: new Uint8Array([0, 0xff, 0, 0x00, 0, 0x40, 0, 0x80]),
        },
      ]);
      const [p16Alpha] = await parseTiffIfdsAsync(rgb16Alpha);
      expect(Array.from(p16Alpha?.rgba ?? [])).toEqual([255, 0, 64, 128]);
    });
  });

  describe("#1656: IFD traversal & cumulative entry caps + linear work", () => {
    it("caps visited IFDs including thumbnails and warns when truncated", async () => {
      const bytes = buildSyntheticIfdChain([
        { thumbnail: false },
        ...Array.from({ length: MAX_TIFF_IFDS }, () => ({ thumbnail: true })),
      ]);
      const dir = readTiffDirectory(bytes);
      expect(dir.descriptors).toHaveLength(1);
      expect(dir.stats.visitedIfds).toBe(MAX_TIFF_IFDS);
      expect(dir.incomplete).toBe(true);

      const adapter = new TiffDocumentAdapter();
      const info = await adapter.load(
        { fileName: "many-thumbs.tif", mimeType: "image/tiff", bytes },
        {},
      );
      expect(info.pageCount).toBe(1);
      expect(info.warnings).toEqual([documentWarnings.tiffPages]);
    });

    it("throws VellumError when all visited IFDs up to cap are thumbnails", () => {
      const bytes = buildSyntheticIfdChain(
        Array.from({ length: MAX_TIFF_IFDS + 5 }, () => ({ thumbnail: true })),
      );
      expectVellumError(() => readTiffDirectory(bytes), "DOCUMENT_OPEN_FAILED");
    });

    it("throws VellumError when cumulative tag entries exceed MAX_TIFF_IFD_ENTRIES", () => {
      const overEntries = buildSyntheticIfdChain(
        Array.from({ length: 12 }, () => ({
          thumbnail: true,
          extraEntryCount: Math.ceil(MAX_TIFF_IFD_ENTRIES / 10),
        })),
      );
      expectVellumError(() => readTiffDirectory(overEntries), "DOCUMENT_OPEN_FAILED");

      // Single IFD claiming more entries than the cumulative limit inside a tiny buffer.
      const tiny = new Uint8Array(32);
      const dv = new DataView(tiny.buffer);
      tiny.set([0x49, 0x49, 0x2a, 0x00], 0);
      dv.setUint32(4, 8, true);
      dv.setUint16(8, MAX_TIFF_IFD_ENTRIES + 1, true);
      expectVellumError(() => readTiffDirectory(tiny), "DOCUMENT_OPEN_FAILED");
    });

    it("reads only one value for scalar tags and handles oversized resolution count in O(1)", () => {
      const badSubfile = buildTiff([
        {
          width: 1,
          height: 1,
          spp: 1,
          bps: [8],
          photometric: 1,
          extraTags: [
            { tag: 254, type: 4, count: 1_000_000, data: new Uint8Array(0), rawOffset: 8 },
          ],
          pixels: new Uint8Array([42]),
        },
      ]);
      expectVellumError(() => readTiffDirectory(badSubfile), "DOCUMENT_OPEN_FAILED");

      const hugeResCount = buildTiff([
        {
          width: 16,
          height: 8,
          spp: 1,
          bps: [8],
          photometric: 1,
          extraTags: [
            { tag: 282, type: 5, count: 1_000_000, data: new Uint8Array(0), rawOffset: 8 },
          ],
          pixels: new Uint8Array(16 * 8).fill(42),
        },
      ]);
      const dir = readTiffDirectory(hugeResCount);
      expect(dir.descriptors[0]?.xResolution).toBeUndefined();
      expect(
        resolveTiffDisplaySize(dir.descriptors[0] as NonNullable<(typeof dir.descriptors)[0]>),
      ).toEqual({
        width: 16,
        height: 8,
      });
    });

    it("scales deterministically linearly (2x input -> 2x work) with step counters", () => {
      const base = readTiffDirectory(buildSyntheticIfdChain([{ thumbnail: false }]));
      const thumb50 = readTiffDirectory(
        buildSyntheticIfdChain([
          { thumbnail: false },
          ...Array.from({ length: 50 }, () => ({ thumbnail: true })),
        ]),
      );
      const thumb100 = readTiffDirectory(
        buildSyntheticIfdChain([
          { thumbnail: false },
          ...Array.from({ length: 100 }, () => ({ thumbnail: true })),
        ]),
      );

      // Marginal cost of thumbnails scales at exact 2.0x.
      const deltaIfds50 = thumb50.stats.visitedIfds - base.stats.visitedIfds;
      const deltaIfds100 = thumb100.stats.visitedIfds - base.stats.visitedIfds;
      const deltaEntries50 = thumb50.stats.totalEntries - base.stats.totalEntries;
      const deltaEntries100 = thumb100.stats.totalEntries - base.stats.totalEntries;
      const deltaReads50 = thumb50.stats.valueReads - base.stats.valueReads;
      const deltaReads100 = thumb100.stats.valueReads - base.stats.valueReads;

      expect(deltaIfds100 / deltaIfds50).toBe(2);
      expect(deltaEntries100 / deltaEntries50).toBe(2);
      // Each thumbnail reads only NewSubfileType (tag 254) once!
      expect(deltaReads50).toBe(50);
      expect(deltaReads100).toBe(100);

      // Multi-page TIFF (20 vs 40 real pages) also scales at exact 2.0x.
      const p20 = readTiffDirectory(
        buildSyntheticIfdChain(Array.from({ length: 20 }, () => ({ thumbnail: false }))),
      );
      const p40 = readTiffDirectory(
        buildSyntheticIfdChain(Array.from({ length: 40 }, () => ({ thumbnail: false }))),
      );
      expect(p40.stats.visitedIfds / p20.stats.visitedIfds).toBe(2);
      expect(p40.stats.totalEntries / p20.stats.totalEntries).toBe(2);
      expect(p40.stats.valueReads / p20.stats.valueReads).toBe(2);
    });

    it("preserves distinction between multi-page TIFF pages and thumbnail subfiles", async () => {
      const mixed = buildTiff([
        { width: 1, height: 1, spp: 3, bps: [8, 8, 8], pixels: new Uint8Array([255, 0, 0]) },
        {
          width: 1,
          height: 1,
          newSubfileType: 1,
          spp: 3,
          bps: [8, 8, 8],
          pixels: new Uint8Array([1, 2, 3]),
        },
        { width: 1, height: 1, spp: 3, bps: [8, 8, 8], pixels: new Uint8Array([0, 255, 0]) },
        {
          width: 1,
          height: 1,
          newSubfileType: 1,
          spp: 3,
          bps: [8, 8, 8],
          pixels: new Uint8Array([4, 5, 6]),
        },
        { width: 1, height: 1, spp: 3, bps: [8, 8, 8], pixels: new Uint8Array([0, 0, 255]) },
      ]);
      const pages = await parseTiffIfdsAsync(mixed);
      expect(pages).toHaveLength(3);
      expect(pages.map((p) => Array.from(p.rgba))).toEqual([
        [255, 0, 0, 255],
        [0, 255, 0, 255],
        [0, 0, 255, 255],
      ]);
    });
  });
});

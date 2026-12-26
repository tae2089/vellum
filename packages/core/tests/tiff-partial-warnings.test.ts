import { describe, expect, it } from "vitest";
import { parseTiffIfdsAsync, TiffDocumentAdapter } from "../src/adapters/tiff-adapter.js";
import { documentWarnings } from "../src/document-warnings.js";

const firstIfd = 10;
const tagCount = 8;
const directorySize = 2 + 12 * tagCount + 4;

interface PageSpec {
  compression?: number;
  thumbnail?: boolean;
  stripOffset?: number;
}

function scan(pages: PageSpec[] = [{}]) {
  // A grayscale pixel before the directories lets the last pointer be
  // incomplete without truncating the image itself.
  const bytes = new Uint8Array(firstIfd + pages.length * directorySize);
  bytes.set([0x49, 0x49, 42, 0, firstIfd, 0, 0, 0, 76]);
  const view = new DataView(bytes.buffer);
  pages.forEach(({ compression, thumbnail, stripOffset }, index) => {
    const start = firstIfd + index * directorySize;
    const tags = [
      [254, 4, thumbnail ? 1 : 0],
      [256, 4, 1],
      [257, 4, 1],
      [258, 3, 8],
      [259, 3, compression ?? 1],
      [262, 3, 1],
      [273, 4, stripOffset ?? 8],
      [279, 4, 1],
    ] as const;
    view.setUint16(start, tags.length, true);
    tags.forEach(([tag, type, value], i) => {
      const offset = start + 2 + i * 12;
      view.setUint16(offset, tag, true);
      view.setUint16(offset + 2, type, true);
      view.setUint32(offset + 4, 1, true);
      view.setUint32(offset + 8, value, true);
    });
    const next = index + 1 < pages.length ? start + directorySize : 0;
    view.setUint32(start + directorySize - 4, next, true);
  });
  return { bytes, view };
}

function load(bytes: Uint8Array, adapter = new TiffDocumentAdapter()) {
  return adapter.load({ fileName: "private-scan.tif", mimeType: "image/tiff", bytes }, {});
}

function tiled(offsets: number[], counts = offsets.map(() => 2), planar = false) {
  // Three visible columns require two 2x1 tiles per plane, including a padded
  // right-hand edge. Keep the actual pixel bytes independent of both tables.
  const start = 20;
  const tags = [
    [256, 4, [3]],
    [257, 4, [1]],
    [258, 3, [8]],
    [262, 3, [planar ? 2 : 1]],
    [277, 3, [planar ? 3 : 1]],
    [284, 3, [planar ? 2 : 1]],
    [322, 4, [2]],
    [323, 4, [1]],
    [324, 4, offsets],
    [325, 4, counts],
  ] as const;
  let cursor = start + 6 + tags.length * 12;
  const bytes = new Uint8Array(cursor + (offsets.length + counts.length) * 4);
  const view = new DataView(bytes.buffer);
  bytes.set([73, 73, 42, 0, start, 0, 0, 0, 20, 21, 22, 0, 40, 41, 42, 0, 60, 61, 62, 0]);
  view.setUint16(start, tags.length, true);
  tags.forEach(([tag, type, values], i) => {
    const entry = start + 2 + i * 12;
    view.setUint16(entry, tag, true);
    view.setUint16(entry + 2, type, true);
    view.setUint32(entry + 4, values.length, true);
    if (values.length <= 1) {
      view.setUint32(entry + 8, values[0] ?? 0, true);
      return;
    }
    view.setUint32(entry + 8, cursor, true);
    for (const value of values) {
      view.setUint32(cursor, value, true);
      cursor += 4;
    }
  });
  return bytes.subarray(0, cursor);
}

describe("partial TIFF tiles (#1300)", () => {
  it("keeps a readable tile when the right edge tile is missing", async () => {
    const input = tiled([8]);
    const info = await load(input);
    expect(info.warnings).toEqual([documentWarnings.tiffTiles]);
    const [page] = await parseTiffIfdsAsync(input);
    expect(Array.from(page?.rgba ?? [])).toEqual([20, 20, 20, 255, 21, 21, 21, 255, 0, 0, 0, 0]);
    expect((await load(tiled([8, 10]))).warnings).toBeUndefined();
  });

  it("detects a missing offset or byte count and short raw tiles", async () => {
    for (const input of [
      tiled([8], [2, 2]),
      tiled([8, 0]),
      tiled([8, 10], [2]),
      tiled([8, 10], []),
      tiled([8, 10], [2, 0]),
      tiled([8, 10], [1, 2]),
    ]) {
      expect((await load(input)).warnings).toEqual([documentWarnings.tiffTiles]);
    }
  });

  it("counts separate RGB planes independently", async () => {
    const offsets = [8, 10, 12, 14, 16, 18];
    const input = tiled(offsets, undefined, true);
    expect((await load(input)).warnings).toBeUndefined();
    const [page] = await parseTiffIfdsAsync(input);
    expect(Array.from(page?.rgba ?? [])).toEqual([
      20, 40, 60, 255, 21, 41, 61, 255, 22, 42, 62, 255,
    ]);
    const missingBlue = tiled(offsets.slice(0, -1), undefined, true);
    expect((await load(missingBlue)).warnings).toEqual([documentWarnings.tiffTiles]);
  });

  it("still rejects absent tile offsets and out-of-bounds pixel reads", async () => {
    await expect(load(tiled([]))).rejects.toMatchObject({ code: "DOCUMENT_OPEN_FAILED" });
    const pastEnd = tiled([8, 900]);
    expect((await load(pastEnd)).warnings).toEqual([documentWarnings.tiffTiles]);
    await expect(parseTiffIfdsAsync(pastEnd)).rejects.toMatchObject({
      code: "DOCUMENT_OPEN_FAILED",
    });
  });
});

describe("partial TIFF imports (#1300)", () => {
  it.each(["cycle", "past end", "short link", "partial entry"])(
    "reports an incomplete page list (%s) and retains decoded pages",
    async (issue) => {
      const { bytes, view } = scan([{}, {}]);
      const last = bytes.length - directorySize;
      if (issue === "cycle") view.setUint32(bytes.length - 4, firstIfd, true);
      if (issue === "past end") view.setUint32(bytes.length - 4, bytes.length, true);
      if (issue === "partial entry") view.setUint16(last, tagCount + 1, true);
      const input = issue === "short link" ? bytes.subarray(0, -1) : bytes;
      const info = await load(input);
      expect(info.pageCount).toBe(2);
      expect(info.warnings).toEqual([documentWarnings.tiffPages]);
      const pages = await parseTiffIfdsAsync(input);
      expect(pages.map((page) => [...page.rgba])).toEqual([
        [76, 76, 76, 255],
        [76, 76, 76, 255],
      ]);
    },
  );

  it("warns at the page limit only when another directory follows", async () => {
    const pages = Array.from({ length: 512 }, () => ({}));
    const complete = await load(scan(pages).bytes);
    expect(complete.pageCount).toBe(512);
    expect(complete.warnings).toBeUndefined();
    const partial = await load(scan([...pages, {}]).bytes);
    expect(partial.pageCount).toBe(512);
    expect(partial.warnings).toEqual([documentWarnings.tiffPages]);
  });

  it("deduplicates fixed warnings and clears them when opening a complete scan", async () => {
    const adapter = new TiffDocumentAdapter();
    const { bytes, view } = scan([
      {},
      { compression: 6 },
      { compression: 7 },
      { compression: 4278 },
      { compression: 4279 },
    ]);
    view.setUint32(bytes.length - 4, firstIfd, true);
    const partial = await load(bytes, adapter);
    expect(partial.pageCount).toBe(5);
    expect(partial.warnings).toEqual([
      documentWarnings.tiffPages,
      documentWarnings.tiffJpeg,
      documentWarnings.tiffCompression,
    ]);
    expect(adapter.cachedPageCount).toBe(0);
    const complete = await load(scan([{}, { thumbnail: true, compression: 7 }]).bytes, adapter);
    expect(complete.pageCount).toBe(1);
    expect(complete.warnings).toBeUndefined();
  });

  it("still rejects an unreadable first directory or truncated image data", async () => {
    const { bytes, view } = scan();
    view.setUint32(4, bytes.length, true);
    await expect(load(bytes)).rejects.toMatchObject({ code: "DOCUMENT_OPEN_FAILED" });
    await expect(load(bytes.subarray(0, 6))).rejects.toMatchObject({
      code: "DOCUMENT_OPEN_FAILED",
    });
    const truncated = scan([{}, { stripOffset: firstIfd + 2 * directorySize }]);
    await expect(parseTiffIfdsAsync(truncated.bytes)).rejects.toMatchObject({
      code: "DOCUMENT_OPEN_FAILED",
    });
  });
});

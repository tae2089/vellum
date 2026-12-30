import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImageDocumentAdapter } from "../src/adapters/image-adapter.js";
import { documentWarnings } from "../src/document-warnings.js";
import { getMessages } from "../src/i18n.js";
import {
  createBlobRandomAccessSource,
  RANDOM_ACCESS_HEADER_BYTES,
} from "../src/random-access-source.js";

const ascii = (text: string) => [...new TextEncoder().encode(text)];
const u32be = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u32le = (n: number) => u32be(n).reverse();

const gifFrame = [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0];
const gifControl = [0x21, 0xf9, 4, 0, 50, 0, 0, 0];
const gif = (...blocks: number[][]) =>
  new Uint8Array([
    ...ascii("GIF89a"),
    1,
    0,
    1,
    0,
    0x80,
    0,
    0,
    0,
    0,
    0,
    255,
    255,
    255,
    ...blocks.flat(),
  ]);

const riffChunk = (type: string, data: number[]) => [
  ...ascii(type),
  ...u32le(data.length),
  ...data,
  ...(data.length % 2 ? [0] : []),
];
const webp = (...chunks: number[][]) => {
  const body = [...ascii("WEBP"), ...chunks.flat()];
  return new Uint8Array([...ascii("RIFF"), ...u32le(body.length), ...body]);
};
const vp8x = (flags: number) => riffChunk("VP8X", [flags, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
const anmf = riffChunk("ANMF", new Array(25).fill(0));

const pngChunk = (type: string, data: number[]) => [
  ...u32be(data.length),
  ...ascii(type),
  ...data,
  0,
  0,
  0,
  0,
];
const png = (...chunks: number[][]) =>
  new Uint8Array([
    ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    ...pngChunk("IHDR", [...u32be(1), ...u32be(1), 8, 2, 0, 0, 0]),
    ...chunks.flat(),
  ]);
const actl = (frames: number) => pngChunk("acTL", [...u32be(frames), ...u32be(0)]);
const idat = pngChunk("IDAT", [1, 2, 3]);
const iend = pngChunk("IEND", []);

async function warningsOf(bytes: Uint8Array): Promise<readonly string[]> {
  const info = await new ImageDocumentAdapter().load(
    { bytes, mimeType: "", fileName: "picture" } as never,
    {} as never,
  );
  return info.warnings ?? [];
}

beforeEach(() => {
  vi.stubGlobal("createImageBitmap", async () => ({ width: 1, height: 1, close() {} }));
});
afterEach(() => vi.unstubAllGlobals());

describe("animated image warning (#2535)", () => {
  it.each([
    ["GIF", gif(gifControl, gifFrame, gifControl, gifFrame, [0x3b])],
    ["GIF cut off inside its second frame", gif(gifFrame, gifFrame.slice(0, 11))],
    ["WebP", webp(vp8x(0x02), riffChunk("ANIM", [0, 0, 0, 0, 0, 0]), anmf, anmf)],
    ["APNG", png(actl(2), idat, iend)],
  ])("says only the first frame of a multi-frame %s is shown", async (_name, bytes) => {
    const warnings = await warningsOf(bytes);
    expect(warnings).toHaveLength(1);
    const ko = getMessages("ko").ui.documentWarningMessages?.[warnings[0]];
    const en = getMessages("en").ui.documentWarningMessages?.[warnings[0]];
    expect(ko).toContain("첫 프레임만");
    expect(en).toContain("Only the first frame");
  });

  it.each([
    ["GIF", gif(gifControl, gifFrame, [0x3b])],
    // Descriptor bytes in a comment or after the trailer are not frames.
    ["GIF with a comment", gif([0x21, 0xfe, gifFrame.length, ...gifFrame, 0], gifFrame, [0x3b])],
    ["GIF with trailing data", gif(gifFrame, [0x3b], gifFrame)],
    ["still WebP", webp(riffChunk("VP8L", [0x2f, 0, 0, 0, 0]))],
    ["one-frame animated WebP", webp(vp8x(0x02), anmf)],
    // The container spec says to ignore ANMF when the animation flag is unset.
    ["WebP without the animation flag", webp(vp8x(0), anmf, anmf)],
    ["PNG", png(idat, iend)],
    ["one-frame APNG", png(actl(1), idat, iend)],
    // acTL is only valid before the first IDAT.
    ["PNG with a late acTL", png(idat, actl(2), iend)],
  ])("does not warn for a single-frame %s", async (_name, bytes) => {
    expect(await warningsOf(bytes)).toEqual([]);
  });

  it.each([
    ["GIF", gif(gifFrame, gifFrame)],
    ["WebP", webp(vp8x(0x02), anmf, anmf)],
    ["APNG", png(actl(2), idat, iend)],
  ])("opens a %s truncated at any byte", async (_name, bytes) => {
    for (let end = 12; end < bytes.length; end++) {
      expect((await warningsOf(bytes.slice(0, end))).length).toBeLessThanOrEqual(1);
    }
  });

  it("stops at chunk lengths that point past the end of the file", async () => {
    const hugeWebp = webp(vp8x(0x02), [...ascii("JUNK"), 255, 255, 255, 255], anmf, anmf);
    const hugePng = png([255, 255, 255, 255, ...ascii("tEXt")], actl(2), idat);
    expect(await warningsOf(hugeWebp)).toEqual([]);
    expect(await warningsOf(hugePng)).toEqual([]);
  });
});

describe("streaming GIF frame detection (#4154)", () => {
  function comment(blockCount: number, lastBlock = 0) {
    const block = [255, ...gifFrame, 0x3b, ...new Array<number>(254 - gifFrame.length).fill(65)];
    return [
      0x21,
      0xfe,
      ...Array.from({ length: blockCount }, () => block).flat(),
      ...(lastBlock ? [lastBlock, ...new Array<number>(lastBlock).fill(65)] : []),
      0,
    ];
  }

  it.each([
    {
      label: "a second frame after the prefix",
      blocks: comment(258),
      suffix: [gifFrame, [0x3b]],
      warn: true,
    },
    {
      label: "a descriptor crossing the prefix boundary",
      blocks: comment(255, 214),
      suffix: [gifFrame, [0x3b]],
      warn: true,
    },
    {
      label: "a trailer after the prefix",
      blocks: comment(258),
      suffix: [[0x3b], gifFrame],
      warn: false,
    },
  ])(
    "matches the buffered warning for $label without materializing the blob",
    async ({ blocks, suffix, warn }) => {
      const bytes = gif(gifFrame, blocks, ...suffix);
      const prefix = bytes.subarray(0, RANDOM_ACCESS_HEADER_BYTES);
      const blob = new Blob([bytes], { type: "image/gif" });
      const source = createBlobRandomAccessSource(blob, prefix);
      const readSlice = vi.spyOn(source, "readSlice");
      const readAll = vi
        .spyOn(source, "readAll")
        .mockRejectedValue(new Error("Unexpected full read"));
      const expected = warn ? [documentWarnings.imageFirstFrame] : [];
      expect(await warningsOf(bytes)).toEqual(expected);
      const info = await new ImageDocumentAdapter().load(
        { bytes: prefix, randomAccess: source, mimeType: "image/gif", fileName: "picture.gif" },
        {},
      );
      expect(info.warnings ?? []).toEqual(expected);
      expect(readAll).not.toHaveBeenCalled();
      expect(readSlice.mock.calls).toHaveLength(1);
      for (const [offset, length] of readSlice.mock.calls) {
        expect(offset).toBeGreaterThanOrEqual(RANDOM_ACCESS_HEADER_BYTES - 9);
        expect(length).toBeLessThanOrEqual(RANDOM_ACCESS_HEADER_BYTES);
        expect(offset + length).toBeLessThanOrEqual(bytes.byteLength);
      }
    },
  );

  it("still decodes the Blob if the additional structure read is unavailable", async () => {
    const bytes = gif(gifFrame, comment(258), gifFrame, [0x3b]);
    const prefix = bytes.subarray(0, RANDOM_ACCESS_HEADER_BYTES);
    const blob = new Blob([bytes], { type: "image/gif" });
    const source = createBlobRandomAccessSource(blob, prefix);
    vi.spyOn(source, "readSlice").mockRejectedValue(new Error("Slice unavailable"));
    const info = await new ImageDocumentAdapter().load(
      { bytes: prefix, randomAccess: source, mimeType: "image/gif", fileName: "picture.gif" },
      {},
    );
    expect(info.warnings ?? []).toEqual([]);
    expect(info.pageCount).toBe(1);
  });

  it("requires the GIF signature even when the filename and MIME type declare GIF", async () => {
    const bytes = gif(gifFrame, comment(258), gifFrame, [0x3b]);
    bytes[0] = 0;
    const prefix = bytes.subarray(0, RANDOM_ACCESS_HEADER_BYTES);
    const source = createBlobRandomAccessSource(new Blob([bytes], { type: "image/gif" }), prefix);
    const read = vi.spyOn(source, "readSlice");
    const info = await new ImageDocumentAdapter().load(
      { bytes: prefix, randomAccess: source, mimeType: "image/gif", fileName: "picture.gif" },
      {},
    );
    expect(info.warnings ?? []).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });
});

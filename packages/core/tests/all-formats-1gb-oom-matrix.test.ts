import { afterEach, describe, expect, it, vi } from "vitest";
import { IfcBimDocumentAdapter } from "../src/adapters/cad-bim-formats.js";
import { DicomDocumentAdapter } from "../src/adapters/dicom-adapter.js";
import { DocxDocumentAdapter } from "../src/adapters/docx/docx-adapter.js";
import { DxfCadDocumentAdapter } from "../src/adapters/dxf-adapter.js";
import { EmailDocumentAdapter } from "../src/adapters/email-adapter.js";
import { HwpWasmDocumentAdapter } from "../src/adapters/hwp-adapter.js";
import { ImageDocumentAdapter } from "../src/adapters/image-adapter.js";
import { scanStreamingJpegDimensions } from "../src/adapters/image-stream-header.js";
import { Model3dDocumentAdapter } from "../src/adapters/model3d-adapter.js";
import { OfficeDocumentAdapter } from "../src/adapters/office-adapter.js";
import { PdfWasmDocumentAdapter } from "../src/adapters/pdf-wasm-adapter.js";
import { PptxDocumentAdapter } from "../src/adapters/pptx/pptx-adapter.js";
import { TiffDocumentAdapter } from "../src/adapters/tiff-adapter.js";
import { XlsxDocumentAdapter } from "../src/adapters/xlsx/xlsx-adapter.js";
import { createDefaultAdapters } from "../src/default-adapters.js";
import { VellumError } from "../src/errors.js";
import type { RandomAccessSource } from "../src/random-access-source.js";

const ONE_POINT_ONE_GIB = 1_100 * 1024 * 1024;

function makeSparseJpeg(exifLen: number, width: number, height: number, totalSize: number) {
  const soi = new Uint8Array([0xff, 0xd8]);
  // APP1 marker spanning > 64 KiB so SOF0 lies beyond the initial header slice.
  const app1 = new Uint8Array(4);
  app1[0] = 0xff;
  app1[1] = 0xe1;
  new DataView(app1.buffer).setUint16(2, exifLen, false);
  const sof0Offset = 2 + 2 + exifLen;
  const sof0 = new Uint8Array(11);
  sof0[0] = 0xff;
  sof0[1] = 0xc0;
  new DataView(sof0.buffer).setUint16(2, 17, false);
  sof0[4] = 8;
  new DataView(sof0.buffer).setUint16(5, height, false);
  new DataView(sof0.buffer).setUint16(7, width, false);
  sof0[9] = 3;

  const segments = [
    { offset: 0, bytes: soi },
    { offset: 2, bytes: app1 },
    { offset: sof0Offset, bytes: sof0 },
  ];
  let readAllCalls = 0;
  const readBytes = (off: number, len: number): Uint8Array => {
    const out = new Uint8Array(Math.max(0, Math.min(len, totalSize - off)));
    const end = off + out.byteLength;
    for (const seg of segments) {
      const lo = Math.max(off, seg.offset);
      const hi = Math.min(end, seg.offset + seg.bytes.byteLength);
      if (lo < hi) out.set(seg.bytes.subarray(lo - seg.offset, hi - seg.offset), lo - off);
    }
    return out;
  };
  const headerBytes = readBytes(0, 65_536);
  const fakeBlob = Object.defineProperties(Object.create(Blob.prototype) as Blob, {
    size: { value: totalSize, enumerable: true },
    type: { value: "image/jpeg", enumerable: true },
  });
  const source: RandomAccessSource = {
    kind: "blob",
    size: totalSize,
    headerBytes,
    blob: fakeBlob,
    async readSlice(off, len) {
      return readBytes(off, len);
    },
    async readAll() {
      readAllCalls++;
      throw new Error("readAll must not be called for Blob-backed streaming images");
    },
  };
  return { source, headerBytes, fakeBlob, readAllCalls: () => readAllCalls };
}

function makeRangeOnlyImageSource(totalSize: number) {
  const pngHeader = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x04, 0x00, 0x00, 0x00, 0x04, 0x00, 0x08, 0x02, 0x00, 0x00, 0x00,
  ]);
  const headerBytes = new Uint8Array(65_536);
  headerBytes.set(pngHeader, 0);
  const source: RandomAccessSource = {
    kind: "range",
    size: totalSize,
    headerBytes,
    async readSlice(off, len) {
      return new Uint8Array(Math.max(0, Math.min(len, totalSize - off)));
    },
    async readAll(opts) {
      if (opts?.maxBytes !== undefined && totalSize > opts.maxBytes) {
        throw new VellumError(
          "STREAMING_MEMORY_LIMIT_EXCEEDED",
          "Range image exceeds in-memory limit.",
        );
      }
      return headerBytes;
    },
  };
  return { source, headerBytes };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Image streaming zero-copy & header guard (#3994)", () => {
  it("scans JPEG SOF0 past a > 64 KiB APP1 EXIF block and enforces IMAGE_TOO_LARGE by default", async () => {
    const createBitmapSpy = vi.fn(async () => ({ width: 100, height: 100, close: vi.fn() }));
    vi.stubGlobal("createImageBitmap", createBitmapSpy);
    const jpeg = makeSparseJpeg(60_000, 30_000, 30_000, ONE_POINT_ONE_GIB);
    expect(await scanStreamingJpegDimensions(jpeg.source)).toEqual({
      width: 30_000,
      height: 30_000,
    });
    const strictAdapter = new ImageDocumentAdapter();
    await expect(
      strictAdapter.load(
        {
          bytes: jpeg.headerBytes,
          totalSize: ONE_POINT_ONE_GIB,
          randomAccess: jpeg.source,
          fileName: "bomb.jpg",
          mimeType: "image/jpeg",
        },
        {},
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof VellumError &&
        err.code === "RENDER_FAILED" &&
        (err.details as { reason?: string } | undefined)?.reason === "IMAGE_TOO_LARGE",
    );
    expect(createBitmapSpy).not.toHaveBeenCalled();
    expect(jpeg.readAllCalls()).toBe(0);
    strictAdapter.dispose();
  });

  it("passes Blob zero-copy to createImageBitmap and supports opt-in allowDownsample resize", async () => {
    const createBitmapSpy = vi.fn(async () => ({ width: 4096, height: 4096, close: vi.fn() }));
    vi.stubGlobal("createImageBitmap", createBitmapSpy);
    const jpeg = makeSparseJpeg(60_000, 30_000, 30_000, ONE_POINT_ONE_GIB);
    const adapter = new ImageDocumentAdapter({ allowDownsample: true });
    const info = await adapter.load(
      {
        bytes: jpeg.headerBytes,
        totalSize: ONE_POINT_ONE_GIB,
        randomAccess: jpeg.source,
        fileName: "aerial.jpg",
        mimeType: "image/jpeg",
      },
      {},
    );
    expect(info.pageCount).toBe(1);
    expect(info.warnings?.some((w) => w.includes("Downsampled"))).toBe(true);
    expect(createBitmapSpy).toHaveBeenCalledWith(
      jpeg.fakeBlob,
      expect.objectContaining({
        resizeWidth: expect.any(Number),
        resizeHeight: expect.any(Number),
        resizeQuality: "medium",
      }),
    );
    expect(jpeg.readAllCalls()).toBe(0);
    adapter.dispose();
  });

  it("fails deterministically with STREAMING_MEMORY_LIMIT_EXCEEDED for 1.1 GiB Range-only images", async () => {
    const ranged = makeRangeOnlyImageSource(ONE_POINT_ONE_GIB);
    const adapter = new ImageDocumentAdapter();
    await expect(
      adapter.load(
        {
          bytes: ranged.headerBytes,
          totalSize: ONE_POINT_ONE_GIB,
          randomAccess: ranged.source,
          fileName: "huge.png",
          mimeType: "image/png",
        },
        {},
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof VellumError && err.code === "STREAMING_MEMORY_LIMIT_EXCEEDED",
    );
    adapter.dispose();
  });
});

describe("17-format 1 GB+ RandomAccessSource opt-in matrix (#3970, #3994)", () => {
  it("exposes supportsRandomAccess === true across every built-in format adapter", () => {
    const defaults = createDefaultAdapters();
    for (const adapter of defaults) {
      expect(adapter.supportsRandomAccess, `default adapter ${adapter.id}`).toBe(true);
    }
    const allAdapters = [
      new PdfWasmDocumentAdapter(),
      new PptxDocumentAdapter(),
      new DocxDocumentAdapter(),
      new XlsxDocumentAdapter(),
      new OfficeDocumentAdapter(),
      new HwpWasmDocumentAdapter(),
      new TiffDocumentAdapter(),
      new DicomDocumentAdapter(),
      new EmailDocumentAdapter(),
      new Model3dDocumentAdapter(),
      new IfcBimDocumentAdapter(),
      new DxfCadDocumentAdapter(),
      new ImageDocumentAdapter(),
    ];
    for (const adapter of allAdapters) {
      expect(adapter.supportsRandomAccess, `adapter ${adapter.id}`).toBe(true);
      adapter.dispose();
    }
  });
});

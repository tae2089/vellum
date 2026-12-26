import { afterEach, describe, expect, it, vi } from "vitest";
import { guardLoad } from "../src/adapters/adapter-load.js";
import { DicomDocumentAdapter } from "../src/adapters/dicom-adapter.js";
import { ImageDocumentAdapter } from "../src/adapters/image-adapter.js";
import { TiffDocumentAdapter } from "../src/adapters/tiff-adapter.js";
import * as tiles from "../src/adapters/tiff-tiles.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function bitmap(width: number) {
  return { width, height: 1, close: vi.fn() };
}

function surface() {
  const drawImage = vi.fn();
  const context = {
    drawImage,
    fillRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
  };
  const canvas = { style: {}, getContext: () => context } as unknown as HTMLCanvasElement;
  return { canvas, drawImage };
}

const superseded = { name: "VellumError", code: "DOCUMENT_OPEN_FAILED" };
const png = { fileName: "image.png", mimeType: "image/png", bytes: new Uint8Array([0x89]) };

describe("Image loads (#1287)", () => {
  it("keeps the newer image drawable and closes each obsolete bitmap once", async () => {
    const adapter = new ImageDocumentAdapter();
    const first = deferred<ReturnType<typeof bitmap>>();
    const old = bitmap(1);
    const current = bitmap(2);
    const next = bitmap(3);
    vi.stubGlobal(
      "createImageBitmap",
      vi
        .fn()
        .mockReturnValueOnce(first.promise)
        .mockResolvedValueOnce(current)
        .mockResolvedValueOnce(next),
    );
    const loading = adapter.load(png, {});
    await adapter.load({ ...png, fileName: "current.png" }, {});
    first.resolve(old);
    await expect(loading).rejects.toMatchObject(superseded);
    expect(old.close).toHaveBeenCalledOnce();
    expect(current.close).not.toHaveBeenCalled();
    const { canvas, drawImage } = surface();
    await adapter.renderPage(0, canvas, { scale: 1 });
    expect(drawImage.mock.calls[0]?.[0]).toBe(current);
    await adapter.load({ ...png, fileName: "next.png" }, {});
    expect(current.close).toHaveBeenCalledOnce();
    adapter.dispose();
    adapter.dispose();
    expect(next.close).toHaveBeenCalledOnce();
  });

  it.each(["dispose", "engine supersession"])("discards a late bitmap after %s", async (action) => {
    const adapter = new ImageDocumentAdapter();
    const first = deferred<ReturnType<typeof bitmap>>();
    const old = bitmap(1);
    vi.stubGlobal("createImageBitmap", () => first.promise);
    let active = true;
    const loading = adapter.load(
      png,
      guardLoad({}, () => active),
    );
    if (action === "dispose") adapter.dispose();
    else active = false;
    first.resolve(old);
    await expect(loading).rejects.toMatchObject(superseded);
    expect(old.close).toHaveBeenCalledOnce();
    await expect(adapter.renderPage(0, surface().canvas, { scale: 1 })).rejects.toThrow();
  });

  it("preserves the previous image when the newest decode fails and an older one finishes", async () => {
    const adapter = new ImageDocumentAdapter();
    const previous = bitmap(1);
    const old = bitmap(2);
    const pending = deferred<typeof old>();
    vi.stubGlobal(
      "createImageBitmap",
      vi
        .fn()
        .mockResolvedValueOnce(previous)
        .mockReturnValueOnce(pending.promise)
        .mockRejectedValueOnce(new Error("Bad image")),
    );
    await adapter.load(png, {});
    const loading = adapter.load(png, {});
    await expect(adapter.load(png, {})).rejects.toThrow("Bad image");
    pending.resolve(old);
    await expect(loading).rejects.toMatchObject(superseded);
    expect(old.close).toHaveBeenCalledOnce();
    expect(previous.close).not.toHaveBeenCalled();
    const { canvas, drawImage } = surface();
    await adapter.renderPage(0, canvas, { scale: 1 });
    expect(drawImage.mock.calls[0]?.[0]).toBe(previous);
    adapter.dispose();
  });
});

// Synthetic DICOM Part 10, explicit VR little endian, encapsulated JPEG frames.
function dicom(modality: "CT" | "MR", frames = 1) {
  const text = (value: string) => [...new TextEncoder().encode(value)];
  const syntax = text("1.2.840.10008.1.2.4.50");
  const item = [0xfe, 0xff, 0, 0xe0];
  const data = [...new Uint8Array(128), ...text("DICM")];
  data.push(2, 0, 16, 0, ...text("UI"), syntax.length, 0, ...syntax);
  data.push(8, 0, 96, 0, ...text("CS"), 2, 0, ...text(modality));
  data.push(40, 0, 8, 0, ...text("IS"), 2, 0, ...text(`${frames} `));
  data.push(0xe0, 0x7f, 16, 0, ...text("OB"), 0, 0, 255, 255, 255, 255);
  data.push(...item, 0, 0, 0, 0);
  for (let i = 0; i < frames; i++) data.push(...item, 4, 0, 0, 0, 255, 216, 255, 217);
  data.push(0xfe, 0xff, 0xdd, 0xe0, 0, 0, 0, 0);
  return {
    fileName: `${modality}.dcm`,
    mimeType: "application/dicom",
    bytes: new Uint8Array(data),
  };
}

function frame(tone: number) {
  return { width: 1, height: 1, rgba: new Uint8ClampedArray([tone, tone, tone, 255]) };
}

describe("DICOM loads (#1287)", () => {
  it("keeps the new pixels, original windowing data and tags after a late custom decode", async () => {
    const first = deferred<ReturnType<typeof frame>>();
    const decode = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(frame(200));
    const adapter = new DicomDocumentAdapter({ customFrameDecoder: decode });
    const loading = adapter.load(dicom("CT"), {});
    await adapter.load(dicom("MR"), {});
    first.resolve(frame(10));
    await expect(loading).rejects.toMatchObject(superseded);
    expect(adapter.getImageData()?.rgba).toEqual(frame(200).rgba);
    expect(adapter.getMetadataTags(["Modality"])).toMatchObject([{ value: "MR" }]);
    adapter.setWindowLevel(100, 100);
    expect(adapter.getImageData()?.rgba[0]).toBe(255);
  });

  it("does not restore a disposed study or request its remaining frames", async () => {
    const first = deferred<ReturnType<typeof frame>>();
    const decode = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(frame(200));
    const adapter = new DicomDocumentAdapter({ customFrameDecoder: decode });
    const loading = adapter.load(dicom("CT", 2), {});
    adapter.dispose();
    first.resolve(frame(10));
    await expect(loading).rejects.toMatchObject(superseded);
    expect(decode).toHaveBeenCalledOnce();
    expect(adapter.getImageData()).toBeNull();
    expect(adapter.getMetadataTags()).toEqual([]);
  });

  it("closes temporary JPEG bitmaps on both success and canvas failure", async () => {
    const adapter = new DicomDocumentAdapter();
    const good = bitmap(1);
    const bad = bitmap(1);
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn().mockResolvedValueOnce(good).mockResolvedValueOnce(bad),
    );
    const context = { drawImage: vi.fn(), getImageData: () => ({ data: frame(20).rgba }) };
    const getContext = vi.fn().mockReturnValueOnce(context).mockReturnValueOnce(null);
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        getContext = getContext;
      },
    );
    await adapter.load(dicom("CT"), {});
    expect(good.close).toHaveBeenCalledOnce();
    await expect(adapter.load(dicom("MR"), {})).rejects.toMatchObject({ code: "RENDER_FAILED" });
    expect(bad.close).toHaveBeenCalledOnce();
    expect(adapter.getMetadataTags(["Modality"])).toMatchObject([{ value: "CT" }]);
  });
});

function tiff(tone: number) {
  // One little-endian IFD with one uncompressed 8-bit grayscale pixel.
  const bytes = new Uint8Array(91);
  const tags = [
    [256, 1],
    [257, 1],
    [258, 8],
    [262, 1],
    [273, 90],
    [279, 1],
  ] as const;
  bytes.set([0x49, 0x49, 42, 0, 8, 0, 0, 0, tags.length, 0]);
  const view = new DataView(bytes.buffer);
  tags.forEach(([tag, value], i) => {
    const offset = 10 + i * 12;
    view.setUint16(offset, tag, true);
    view.setUint16(offset + 2, 3, true);
    view.setUint32(offset + 4, 1, true);
    view.setUint16(offset + 8, value, true);
  });
  bytes[90] = tone;
  return { fileName: `${tone}.tif`, mimeType: "image/tiff", bytes };
}

async function startTiffRender() {
  const { canvas, drawImage } = surface();
  const tones: number[] = [];
  vi.stubGlobal(
    "ImageData",
    class {
      constructor(readonly data: Uint8ClampedArray) {}
    },
  );
  const putImageData = (image: ImageData) => tones.push(image.data[0] ?? -1);
  vi.stubGlobal("document", {
    createElement: () => ({ getContext: () => ({ putImageData }) }),
  });
  const adapter = new TiffDocumentAdapter();
  await adapter.load(tiff(10), {});
  const gate = deferred<void>();
  const decode = tiles.decodeTiffRgbaAsync;
  const reads = vi
    .spyOn(tiles, "decodeTiffRgbaAsync")
    .mockImplementationOnce(async (bytes, desc) => {
      const rgba = await decode(bytes, desc);
      await gate.promise;
      return rgba;
    });
  const rendering = adapter.renderPage(0, canvas, { scale: 1 });
  expect(reads).toHaveBeenCalledOnce();
  async function finish() {
    gate.resolve();
    await rendering;
  }
  return { adapter, canvas, drawImage, tones, reads, finish };
}

describe("TIFF lazy page reads (#1287)", () => {
  it("never paints a prior document or replaces the new page cache", async () => {
    const { adapter, canvas, drawImage, tones, reads, finish } = await startTiffRender();
    await adapter.load(tiff(200), {});
    await adapter.renderPage(0, canvas, { scale: 3 });
    await finish();
    expect(canvas.width).toBe(3);
    expect(drawImage).toHaveBeenCalledOnce();
    expect(adapter.cachedPageCount).toBe(1);
    await adapter.renderPage(0, canvas, { scale: 1 });
    expect(reads).toHaveBeenCalledTimes(2);
    expect(tones).toEqual([200, 200]);
  });

  it("ignores late pixels even when the replacement renders to a different canvas", async () => {
    const { adapter, canvas, drawImage, tones, finish } = await startTiffRender();
    await adapter.load(tiff(200), {});
    await adapter.renderPage(0, surface().canvas, { scale: 2 });
    await finish();
    expect(canvas.style).toEqual({});
    expect(drawImage).not.toHaveBeenCalled();
    expect(tones).toEqual([200]);
  });

  it("does not repopulate the cache or paint after disposal", async () => {
    const { adapter, canvas, drawImage, finish } = await startTiffRender();
    adapter.dispose();
    await finish();
    expect(adapter.cachedPageCount).toBe(0);
    expect(canvas.style).toEqual({});
    expect(drawImage).not.toHaveBeenCalled();
  });

  it("keeps the newer scale when reusing a canvas within the same TIFF", async () => {
    const { adapter, canvas, drawImage, finish } = await startTiffRender();
    await adapter.renderPage(0, canvas, { scale: 2 });
    await finish();
    expect(canvas.width).toBe(2);
    expect(drawImage).toHaveBeenCalledOnce();
  });
});

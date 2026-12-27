import { afterEach, describe, expect, it, vi } from "vitest";
import { ImageDocumentAdapter } from "../src/adapters/image-adapter.js";
import { getMessages } from "../src/i18n.js";

function jpegHeader(width: number, height: number): Uint8Array {
  return new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xc0,
    0,
    11,
    8,
    height >> 8,
    height & 255,
    width >> 8,
    width & 255,
    1,
    1,
    0x11,
    0,
    0xff,
    0xd9,
  ]);
}

const load = (bytes: Uint8Array) =>
  new ImageDocumentAdapter().load(
    { bytes, mimeType: "image/jpeg", fileName: "photo.jpg" } as never,
    {} as never,
  );

afterEach(() => vi.unstubAllGlobals());

describe("image pixel limit (#2579)", () => {
  it.each([
    [4600, 4000],
    [6000, 4000],
    [9000, 100],
  ])("reports a %ix%i JPEG as over the image limit before decoding", async (width, height) => {
    const decode = vi.fn();
    vi.stubGlobal("createImageBitmap", decode);
    await expect(load(jpegHeader(width, height))).rejects.toMatchObject({
      code: "RENDER_FAILED",
      details: { reason: "IMAGE_TOO_LARGE", width, height, pixels: width * height },
    });
    expect(decode).not.toHaveBeenCalled();
  });

  it("reports the same limit when only the decoder reveals the size", async () => {
    vi.stubGlobal("createImageBitmap", async () => ({ width: 6000, height: 4000, close() {} }));
    await expect(load(new Uint8Array([0xff, 0xd8, 0xff]))).rejects.toMatchObject({
      code: "RENDER_FAILED",
      details: { reason: "IMAGE_TOO_LARGE", width: 6000, height: 4000, pixels: 24_000_000 },
    });
  });

  it("still opens an image within the limit", async () => {
    vi.stubGlobal("createImageBitmap", async () => ({ width: 4000, height: 3000, close() {} }));
    expect((await load(jpegHeader(4000, 3000))).pageCount).toBe(1);
  });

  it("keeps invalid dimensions separate from oversized ones", async () => {
    const gif = new Uint8Array(13);
    gif.set(new TextEncoder().encode("GIF89a"));
    gif[8] = 100;
    const error = await load(gif).catch((err) => err);
    expect(error.code).toBe("RENDER_FAILED");
    expect(error.details.reason).toBeUndefined();
  });

  it("explains the limit and the lower-resolution remedy in both languages", () => {
    const ko = getMessages("ko").ui.imageTooLarge;
    const en = getMessages("en").ui.imageTooLarge;
    for (const text of [ko, en]) {
      expect(text).toContain("16,777,216");
      expect(text).toContain("8,192");
    }
    expect(ko).toContain("해상도를 낮");
    expect(en).toContain("lower resolution");
  });
});

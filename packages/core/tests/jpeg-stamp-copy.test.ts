import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_ANNOTATION_IMAGE_DATA_URL_LEN } from "../src/annotation-image.js";
import { createJpegStampCopy } from "../src/jpeg-stamp-copy.js";

// Header only. The browser suite uses real JPEGs and EXIF orientations.
function frame(width = 4, height = 3, marker = 0xc0): Uint8Array<ArrayBuffer> {
  return Uint8Array.of(
    0xff,
    0xd8,
    0xff,
    marker,
    0,
    11,
    8,
    height >> 8,
    height,
    width >> 8,
    width,
    1,
    1,
    17,
    0,
    0xff,
    0xda,
    0,
    8,
    1,
    1,
    0,
    0,
    63,
    0,
    0xff,
    0xd9,
  );
}

function setup(encode?: () => Promise<Blob>, width = 3, height = 4) {
  const close = vi.fn();
  const decode = vi.fn(async () => ({ width, height, close }));
  const drawImage = vi.fn();
  vi.stubGlobal("createImageBitmap", decode);
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      getContext() {
        return encode ? { drawImage } : null;
      }
      convertToBlob = encode;
    },
  );
  return { decode, drawImage, close };
}

const failure = { name: "VellumError", code: "JPEG_STAMP_COPY_FAILED" };
afterEach(() => vi.unstubAllGlobals());

describe("createJpegStampCopy", () => {
  it("checks JPEG headers, source byte size and pixel count before decoding", async () => {
    const { decode } = setup();
    const oversized = new Blob([new Uint8Array(20 * 1024 * 1024 + 1)]);
    const read = vi.spyOn(oversized, "arrayBuffer");
    for (const input of [
      oversized,
      new Uint8Array(),
      Uint8Array.of(0xff, 0xd8, 0xff, 0xff),
      frame(0),
      frame(4097, 4096),
      frame(4, 3, 0xc3),
      frame().subarray(0, 10),
      Uint8Array.of(0xff, 0xd8, 0xff, 0xe1, 0, 1, ...frame().subarray(2)),
    ]) {
      await expect(createJpegStampCopy(input)).rejects.toMatchObject(failure);
    }
    expect(read).not.toHaveBeenCalled();
    expect(decode).not.toHaveBeenCalled();
  });

  it("does not substitute the input when the decoder or the canvas is unavailable", async () => {
    const { decode, close } = setup();
    decode.mockRejectedValueOnce(new Error("could not decode"));
    await expect(createJpegStampCopy(frame())).rejects.toMatchObject(failure);
    await expect(createJpegStampCopy(frame())).rejects.toMatchObject(failure);
    expect(close).toHaveBeenCalledOnce();
  });

  it("reads typed arrays from a different window without using the backing buffer outside the view", async () => {
    const source = runInNewContext("Uint8Array.of(0, ...bytes, 0).subarray(1, -1)", {
      bytes: frame(4, 3, 0xc2),
    });
    const { decode, close } = setup(async () => new Blob([frame(3, 4)], { type: "image/jpeg" }));
    const copy = await createJpegStampCopy(source);
    expect(copy).toMatchObject({ width: 3, height: 4 });
    expect(decode).toHaveBeenCalledWith(expect.any(Blob), { imageOrientation: "from-image" });
    expect(close).toHaveBeenCalledOnce();
  });

  it("drops encoder APP1 blocks on either side of the frame and keeps the scan", async () => {
    const bytes = frame(3, 4);
    const app = Uint8Array.of(0xff, 0xe1, 0, 6, 69, 120, 105, 102);
    const parts = [bytes.subarray(0, 2), app, bytes.subarray(2, 15), app, bytes.subarray(15)];
    setup(async () => new Blob(parts, { type: "image/jpeg" }));
    const copy = await createJpegStampCopy(frame());
    expect(copy.imageDataUrl).toEqual(
      `data:image/jpeg;base64,${btoa(String.fromCharCode(...bytes))}`,
    );
  });

  it("disposes mismatched bitmaps before drawing", async () => {
    const { drawImage, close } = setup(async () => new Blob(), 2, 1);
    await expect(createJpegStampCopy(frame())).rejects.toMatchObject(failure);
    expect(close).toHaveBeenCalledOnce();
    expect(drawImage).not.toHaveBeenCalled();
  });

  it("fails closed on encoder error, PNG substitution, invalid or oversized output", async () => {
    const options = { type: "image/jpeg" };
    const maxBytes =
      Math.floor((MAX_ANNOTATION_IMAGE_DATA_URL_LEN - "data:image/jpeg;base64,".length) / 4) * 3;
    for (const encode of [
      async () => {
        throw new Error("encode");
      },
      async () => new Blob([frame()], { type: "image/png" }),
      async () => new Blob([Uint8Array.of(0x89, 0x50, 0x4e, 0x47)], options),
      async () => new Blob([frame(2, 3)], options),
      async () => new Blob([frame(), new Uint8Array(maxBytes + 1 - frame().length)], options),
    ]) {
      const { drawImage, close } = setup(encode);
      await expect(createJpegStampCopy(frame())).rejects.toMatchObject(failure);
      expect(close).toHaveBeenCalledOnce();
      expect(drawImage).toHaveBeenCalledOnce();
    }
  });
});

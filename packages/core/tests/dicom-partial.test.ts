import { describe, expect, it, vi } from "vitest";
import { DicomDocumentAdapter, parseDicomPart10 } from "../src/adapters/dicom-adapter.js";
import { DICOM_RLE_TS } from "../src/adapters/dicom-rle.js";
import { documentWarnings } from "../src/document-warnings.js";
import { VellumError } from "../src/errors.js";
import { buildPartialDicom } from "./dicom-partial-fixture.js";

const metadataWarning = "Some DICOM metadata could not be read.";
const countWarning = documentWarnings.dicomFrameCount;
const source = (bytes: Uint8Array) => ({
  bytes,
  mimeType: "application/dicom",
  fileName: "synthetic-example.dcm",
});
const failed = { name: "VellumError", code: "DOCUMENT_OPEN_FAILED" };

function encapsulated(syntax: string, frame: number[], count = 1, copies = 1): Uint8Array {
  const text = (s: string) => [...new TextEncoder().encode(s)];
  const uid = text(syntax.length % 2 ? `${syntax}\0` : syntax);
  const bytes = [...new Uint8Array(128), ...text("DICM")];
  const item = [0xfe, 0xff, 0, 0xe0];
  bytes.push(2, 0, 16, 0, ...text("UI"), uid.length, 0, ...uid);
  bytes.push(40, 0, 8, 0, ...text("IS"), 2, 0, ...text(`${count} `));
  bytes.push(40, 0, 16, 0, ...text("US"), 2, 0, 2, 0);
  bytes.push(40, 0, 17, 0, ...text("US"), 2, 0, 2, 0);
  bytes.push(0xe0, 0x7f, 16, 0, ...text("OB"), 0, 0, 255, 255, 255, 255);
  bytes.push(...item, 0, 0, 0, 0);
  for (let i = 0; i < copies; i++) bytes.push(...item, frame.length, 0, 0, 0, ...frame);
  bytes.push(0xfe, 0xff, 0xdd, 0xe0, 0, 0, 0, 0);
  return new Uint8Array(bytes);
}

describe("#1300 partial DICOM documents", () => {
  it("retains usable pixels and reports only a fixed warning for incomplete metadata", async () => {
    const adapter = new DicomDocumentAdapter();
    const bytes = buildPartialDicom();
    const info = await adapter.load(source(bytes), {});
    expect(info.warnings).toEqual([metadataWarning]);
    expect(info.pages).toMatchObject([{ width: 2, height: 2 }]);
    expect(adapter.getImageData()?.rawPixels).toEqual(new Uint8Array([0, 85, 170, 255]));
    expect(adapter.getMetadataTags(["Modality"])[0]?.value).toBe("OT");
    expect(parseDicomPart10(bytes).warnings).toEqual([metadataWarning]);
    const complete = await adapter.load(source(buildPartialDicom("complete")), {});
    expect(complete.warnings).toBeUndefined();
  });

  it("distinguishes a complete trailing tag from a short header or unfinished sequence", () => {
    const base = buildPartialDicom("complete");
    const tail = (bytes: number[]) => parseDicomPart10(new Uint8Array([...base, ...bytes]));
    const tag = [1, 128, 16, 0, 0x4f, 0x42, 0, 0];
    expect(tail([...tag, 2, 0, 0, 0, 1, 2]).warnings).toEqual([]);
    expect(tail(tag.slice(0, 6)).warnings).toEqual([metadataWarning]);
    expect(tail(tag).warnings).toEqual([metadataWarning]);
    const sq = [1, 128, 16, 0, 0x53, 0x51, 0, 0, 255, 255, 255, 255];
    expect(tail(sq).warnings).toEqual([metadataWarning]);
    expect(tail([...sq, 0xfe, 0xff, 0xdd, 0xe0, 0, 0, 0, 0]).warnings).toEqual([]);
  });

  it("#378 still rejects missing pixel data and preserves the previous adapter image", async () => {
    const adapter = new DicomDocumentAdapter();
    const full = buildPartialDicom("complete");
    await adapter.load(source(full), {});
    const original = adapter.getImageData();
    const short = buildPartialDicom("pixels");
    const shortDeclared = short.slice();
    shortDeclared[shortDeclared.length - 6] = 2;
    for (const bytes of [short, shortDeclared, full.slice(0, -8), full.slice(0, -16)]) {
      expect(() => parseDicomPart10(bytes)).toThrow(VellumError);
      await expect(adapter.load(source(bytes), {})).rejects.toMatchObject(failed);
      expect(adapter.getImageData()).toBe(original);
    }
  });

  it("warns on frame-count disagreement but only exposes complete decoded frames", async () => {
    const jpeg = encapsulated("1.2.840.10008.1.2.4.50", [255, 216, 255, 217], 2);
    const frame = { width: 2, height: 2, rgba: new Uint8ClampedArray(16) };
    const decode = vi.fn().mockResolvedValue(frame);
    const adapter = new DicomDocumentAdapter({ customFrameDecoder: decode });
    const info = await adapter.load(source(jpeg), {});
    expect(info.pageCount).toBe(1);
    expect(info.warnings).toEqual([countWarning]);
    await expect(adapter.load(source(jpeg.slice(0, -10)), {})).rejects.toMatchObject(failed);
    expect(decode).toHaveBeenCalledTimes(1);
    decode.mockResolvedValue({ ...frame, rgba: new Uint8ClampedArray(12) });
    await expect(adapter.load(source(jpeg), {})).rejects.toMatchObject(failed);
    decode.mockResolvedValue({ ...frame, width: 1, rgba: new Uint8ClampedArray(8) });
    await expect(adapter.load(source(jpeg), {})).rejects.toMatchObject(failed);
  });

  it("reports missing pixels when a compressed image has no frames", async () => {
    const empty = encapsulated("1.2.840.10008.1.2.4.50", [], 1, 0);
    await expect(new DicomDocumentAdapter().load(source(empty), {})).rejects.toMatchObject({
      ...failed,
      details: { reason: "DICOM_PIXELS_INCOMPLETE" },
    });
  });

  it("does not fill missing RLE runs with zeros", async () => {
    const header = new Uint8Array(64);
    header[0] = 1;
    header[4] = 64;
    const rle = (run: number[]) => encapsulated(DICOM_RLE_TS, [...header, ...run]);
    expect(parseDicomPart10(rle([253, 85])).rawPixels).toEqual(new Uint8Array(4).fill(85));
    const adapter = new DicomDocumentAdapter();
    for (const run of [[255, 85], [253], [3, 85, 85], []]) {
      await expect(adapter.load(source(rle(run)), {})).rejects.toMatchObject(failed);
    }
    expect(adapter.getImageData()).toBeNull();
  });

  it("flags complete extra native frames, excluding a single padding byte", async () => {
    const adapter = new DicomDocumentAdapter();
    const base = buildPartialDicom("complete");
    const lengthOffset = base.length - 8;
    const extra = new Uint8Array([...base, 1, 2, 3, 4]);
    extra[lengthOffset] = 8;
    const info = await adapter.load(source(extra), {});
    expect(info.pageCount).toBe(1);
    expect(info.warnings).toEqual([countWarning]);
    const padded = base.slice(0, -2);
    const rowsOffset = base.length - 38;
    const columnsOffset = base.length - 28;
    padded[rowsOffset] = 1;
    padded[columnsOffset] = 1;
    padded[lengthOffset] = 2;
    padded[padded.length - 1] = 0;
    const single = await adapter.load(source(padded), {});
    expect(single.pages).toMatchObject([{ width: 1, height: 1 }]);
    expect(single.warnings).toBeUndefined();
  });

  it("reports extra RLE frames without claiming all frames were shown", async () => {
    const header = new Uint8Array(64);
    header[0] = 1;
    header[4] = 64;
    const rle = (copies: number) => encapsulated(DICOM_RLE_TS, [...header, 253, 85], 2, copies);
    const adapter = new DicomDocumentAdapter();
    const extra = await adapter.load(source(rle(3)), {});
    expect(extra.pageCount).toBe(2);
    expect(extra.warnings).toEqual([countWarning]);
    const complete = await adapter.load(source(rle(2)), {});
    expect(complete.warnings).toEqual(["DICOM contains 2 frames (all exposed as pages)."]);
  });
});

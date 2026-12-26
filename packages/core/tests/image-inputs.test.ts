import { afterEach, describe, expect, it, vi } from "vitest";
import { ImageDocumentAdapter } from "../src/adapters/image-adapter.js";
import { resolveDocumentSource } from "../src/document-loader.js";
import { VellumEngine } from "../src/engine.js";

const ascii = (value: string) => new TextEncoder().encode(value);
const headers = [
  { name: "GIF87a", mime: "image/gif", ext: "gif", bytes: ascii("GIF87a") },
  { name: "GIF89a", mime: "image/gif", ext: "gif", bytes: ascii("GIF89a") },
  { name: "WebP", mime: "image/webp", ext: "webp", bytes: ascii("RIFF\x04\0\0\0WEBP") },
  { name: "JPEG", mime: "image/jpeg", ext: "jpg", bytes: new Uint8Array([0xff, 0xd8, 0xff]) },
  { name: "PNG", mime: "image/png", ext: "png", bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
];

// Header fixtures exercise format selection. Only the browser decoder is substituted.
function mockDecoder() {
  const bitmap = { width: 17, height: 11, close: vi.fn() };
  const decode = vi.fn(async (_blob: Blob) => bitmap);
  vi.stubGlobal("createImageBitmap", decode);
  return {
    bitmap,
    decode,
    async verify(mime: string, bytes: Uint8Array) {
      expect(decode).toHaveBeenCalledOnce();
      const blob = decode.mock.calls[0][0];
      expect(blob).toBeInstanceOf(Blob);
      expect(blob.type).toBe(mime);
      expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes);
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe.each(headers)("$name image inputs (#1401)", ({ bytes, mime, ext }) => {
  const fileName = `photo.${ext.toUpperCase()}`;
  const wrongMime = mime === "image/png" ? "image/jpeg" : "image/png";

  it("accepts the exact byte signature, MIME and extension independently", () => {
    const adapter = new ImageDocumentAdapter();
    expect(adapter.canHandle("", "document", bytes)).toBe(true);
    expect(adapter.canHandle(mime, "document", new Uint8Array())).toBe(true);
    expect(adapter.canHandle("", fileName, new Uint8Array())).toBe(true);
  });

  it.each([
    { kind: "Uint8Array", input: bytes },
    { kind: "ArrayBuffer", input: bytes.slice().buffer },
    { kind: "untyped Blob", input: new Blob([bytes]) },
    { kind: "generic Blob", input: new Blob([bytes], { type: "application/octet-stream" }) },
    { kind: "typed File", input: new File([bytes], "photo", { type: mime }) },
    { kind: "extension-only File", input: new File([bytes], fileName) },
    { kind: "mistyped File", input: new File([bytes], "photo", { type: wrongMime }) },
  ])("preserves the detected type from $kind through engine.load", async ({ input }) => {
    const name = input instanceof File ? input.name : "document";
    const resolved = await resolveDocumentSource(input);
    expect(resolved).toMatchObject({ fileName: name, mimeType: mime, bytes });
    const decoder = mockDecoder();
    const engine = new VellumEngine();
    try {
      const doc = await engine.load(input);
      expect(doc).toMatchObject({
        title: name,
        mimeType: mime,
        pageCount: 1,
        pages: [{ pageIndex: 0, width: 17, height: 11, rotation: 0 }],
      });
      expect(engine.getState().document).toBe(doc);
      await decoder.verify(mime, bytes);
    } finally {
      engine.dispose();
    }
    expect(decoder.bitmap.close).toHaveBeenCalledOnce();
  });

  it.each(["", wrongMime])("resolves a direct adapter load with MIME '%s'", async (mimeType) => {
    const decoder = mockDecoder();
    const adapter = new ImageDocumentAdapter();
    try {
      const doc = await adapter.load({ bytes, fileName: "document", mimeType }, {});
      expect(doc.mimeType).toBe(mime);
      await decoder.verify(mime, bytes);
    } finally {
      adapter.dispose();
    }
  });
});

describe("unrecognized image inputs (#1401)", () => {
  it.each([
    ...headers.map(({ name, bytes }) => ({
      name: `short ${name}`,
      bytes: bytes.subarray(0, bytes.length - 1),
    })),
    { name: "empty input", bytes: new Uint8Array() },
    { name: "unknown GIF version", bytes: ascii("GIF88a") },
    { name: "RIFF audio", bytes: ascii("RIFF\x04\0\0\0WAVE") },
    { name: "WEBP without RIFF", bytes: ascii("FORM\x04\0\0\0WEBP") },
    { name: "misplaced WEBP", bytes: ascii("RIFFWEBPdata") },
  ])("rejects $name before decoding", async ({ bytes }) => {
    const { decode } = mockDecoder();
    const adapter = new ImageDocumentAdapter();
    expect(adapter.canHandle("", "document", bytes)).toBe(false);
    const resolved = await resolveDocumentSource(bytes);
    expect(resolved.mimeType).not.toMatch(/^image\//);
    const engine = new VellumEngine();
    try {
      await expect(engine.load(bytes)).rejects.toMatchObject({ code: "UNSUPPORTED_FORMAT" });
      expect(engine.getState().document).toBeNull();
      expect(decode).not.toHaveBeenCalled();
    } finally {
      engine.dispose();
    }
  });
});

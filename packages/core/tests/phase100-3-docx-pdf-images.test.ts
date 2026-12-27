import { describe, expect, it, vi } from "vitest";
import { layoutDocxDocument } from "../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../src/adapters/docx/docx-parser.js";
import { exportDocxLayoutToPdf } from "../src/adapters/docx/docx-pdf-export.js";
import { embedImageXObject, type ImageDecodeBudget } from "../src/adapters/docx/docx-pdf-images.js";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import { zlibDeflateSync } from "../src/pdf-flate.js";
import { zlibInflateSync } from "../src/pdf-flate-inflate.js";

const enc = new TextEncoder();

function crc32Bytes(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c ^= data[i] ?? 0;
    for (let b = 0; b < 8; b++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32Bytes(out.subarray(4, 8 + data.length)), false);
  return out;
}

function buildPng(opts: {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  interlace?: number;
  rawScanlines: Uint8Array;
  palette?: Uint8Array;
  trns?: Uint8Array;
}): Uint8Array {
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, opts.width, false);
  dv.setUint32(4, opts.height, false);
  ihdr[8] = opts.bitDepth;
  ihdr[9] = opts.colorType;
  ihdr[12] = opts.interlace ?? 0;
  const parts: Uint8Array[] = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
  ];
  if (opts.palette) parts.push(pngChunk("PLTE", opts.palette));
  if (opts.trns) parts.push(pngChunk("tRNS", opts.trns));
  parts.push(pngChunk("IDAT", zlibDeflateSync(opts.rawScanlines)));
  parts.push(pngChunk("IEND", new Uint8Array(0)));
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

function captureObjects() {
  const objs: Array<{ dict: string; data: Uint8Array }> = [];
  return {
    objs,
    add: (dict: string, data: Uint8Array) => {
      objs.push({ dict, data });
      return objs.length;
    },
  };
}

function buildMinimalJpeg(width: number, height: number): Uint8Array {
  return new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x03,
    0x01,
    0x11,
    0x00,
    0x02,
    0x11,
    0x01,
    0x03,
    0x11,
    0x01,
    0xff,
    0xd9,
  ]);
}

function buildMultiImageDocx(images: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const rels = images
    .map(
      (img, i) =>
        `<Relationship Id="rImg${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${img.name}"/>`,
    )
    .join("");
  const drawings = images
    .map(
      (_, i) =>
        `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="914400"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rImg${i + 1}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`,
    )
    .join("");
  return buildStoredZip([
    {
      name: "word/_rels/document.xml.rels",
      data: enc.encode(`<Relationships>${rels}</Relationships>`),
    },
    {
      name: "word/document.xml",
      data: enc.encode(`<w:document><w:body>${drawings}<w:sectPr/></w:body></w:document>`),
    },
    ...images.map((img) => ({ name: `word/media/${img.name}`, data: img.data })),
  ]);
}

describe("Phase 100-3 #1472: PNG tRNS transparency exported as PDF /SMask", () => {
  it("writes compressed /SMask alpha for grayscale (8-bit and 16-bit) PNGs with tRNS", async () => {
    // 8-bit 2x2 grayscale: transparent color = 0x10; pixels: [0x10, 0x80, 0xff, 0x10]
    const gray8 = buildPng({
      width: 2,
      height: 2,
      bitDepth: 8,
      colorType: 0,
      rawScanlines: new Uint8Array([0, 0x10, 0x80, 0, 0xff, 0x10]),
      trns: new Uint8Array([0x00, 0x10]),
    });
    const c8 = captureObjects();
    expect(await embedImageXObject(gray8, c8.add)).toBe(2);
    const smask8 = c8.objs[0];
    const img8 = c8.objs[1];
    if (!smask8 || !img8) throw new Error("Expected smask and image objects");
    expect(smask8.dict).toContain("/ColorSpace /DeviceGray");
    expect(smask8.dict).toContain("/Filter /FlateDecode");
    expect(img8.dict).toContain("/SMask 1 0 R");
    expect(img8.dict).toContain("/Filter /FlateDecode");
    expect(Array.from(zlibInflateSync(smask8.data) ?? [])).toEqual([0, 255, 255, 0]);
    expect(Array.from(zlibInflateSync(img8.data) ?? [])).toEqual([0x10, 0x80, 0xff, 0x10]);

    // 16-bit 2x1 grayscale: transparent = 0x1234; pixel 0 = 0x1234 (transparent), pixel 1 = 0x1256 (opaque, same high byte!)
    const gray16 = buildPng({
      width: 2,
      height: 1,
      bitDepth: 16,
      colorType: 0,
      rawScanlines: new Uint8Array([0, 0x12, 0x34, 0x12, 0x56]),
      trns: new Uint8Array([0x12, 0x34]),
    });
    const c16 = captureObjects();
    expect(await embedImageXObject(gray16, c16.add)).toBe(2);
    expect(Array.from(zlibInflateSync(c16.objs[0]?.data) ?? [])).toEqual([0, 255]);
  });

  it("writes compressed /SMask alpha for RGB (8-bit, 16-bit, and Adam7) PNGs with tRNS", async () => {
    // 8-bit 2x1 RGB: transparent color = (255, 0, 255)
    const rgb8 = buildPng({
      width: 2,
      height: 1,
      bitDepth: 8,
      colorType: 2,
      rawScanlines: new Uint8Array([0, 255, 0, 255, 10, 120, 230]),
      trns: new Uint8Array([0, 255, 0, 0, 0, 255]),
    });
    const cRgb = captureObjects();
    expect(await embedImageXObject(rgb8, cRgb.add)).toBe(2);
    expect(cRgb.objs[1]?.dict).toContain("/SMask 1 0 R");
    expect(cRgb.objs[1]?.dict).toContain("/ColorSpace /DeviceRGB");
    expect(cRgb.objs[1]?.dict).toContain("/Filter /FlateDecode");
    expect(Array.from(zlibInflateSync(cRgb.objs[0]?.data) ?? [])).toEqual([0, 255]);
    expect(Array.from(zlibInflateSync(cRgb.objs[1]?.data) ?? [])).toEqual([
      255, 0, 255, 10, 120, 230,
    ]);

    // 16-bit 2x1 RGB: transparent = (0x0102, 0x0304, 0x0506)
    const rgb16 = buildPng({
      width: 2,
      height: 1,
      bitDepth: 16,
      colorType: 2,
      rawScanlines: new Uint8Array([
        0, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x01, 0x99, 0x03, 0x04, 0x05, 0x06,
      ]),
      trns: new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05, 0x06]),
    });
    const cRgb16 = captureObjects();
    expect(await embedImageXObject(rgb16, cRgb16.add)).toBe(2);
    expect(Array.from(zlibInflateSync(cRgb16.objs[0]?.data) ?? [])).toEqual([0, 255]);

    // Adam7 2x2 RGB: (0,0) and (1,1) are transparent magenta
    const adamRgb = buildPng({
      width: 2,
      height: 2,
      bitDepth: 8,
      colorType: 2,
      interlace: 1,
      rawScanlines: new Uint8Array([
        0,
        255,
        0,
        255, // pass 0: (0,0)
        0,
        0,
        200,
        0, // pass 5: (1,0)
        0,
        0,
        0,
        200,
        255,
        0,
        255, // pass 6: (0,1), (1,1)
      ]),
      trns: new Uint8Array([0, 255, 0, 0, 0, 255]),
    });
    const cAdam = captureObjects();
    expect(await embedImageXObject(adamRgb, cAdam.add)).toBe(2);
    expect(Array.from(zlibInflateSync(cAdam.objs[0]?.data) ?? [])).toEqual([0, 255, 255, 0]);
  });

  it("writes compressed /SMask alpha (including partial alpha) for palette PNGs with tRNS", async () => {
    // 4-entry palette, tRNS specifies only first 3 entries: [0, 128, 255]; index 3 defaults to 255
    const palette = new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0]);
    const palPng = buildPng({
      width: 4,
      height: 1,
      bitDepth: 8,
      colorType: 3,
      rawScanlines: new Uint8Array([0, 0, 1, 2, 3]),
      palette,
      trns: new Uint8Array([0, 128, 255]),
    });
    const cPal = captureObjects();
    expect(await embedImageXObject(palPng, cPal.add)).toBe(2);
    expect(cPal.objs[1]?.dict).toContain("/SMask 1 0 R");
    expect(cPal.objs[1]?.dict).toContain("/Filter /FlateDecode");
    expect(Array.from(zlibInflateSync(cPal.objs[0]?.data) ?? [])).toEqual([0, 128, 255, 255]);
    expect(Array.from(zlibInflateSync(cPal.objs[1]?.data) ?? [])).toEqual(Array.from(palette));

    // 4-bit palette PNG with tRNS
    const pal4 = buildPng({
      width: 2,
      height: 1,
      bitDepth: 4,
      colorType: 3,
      rawScanlines: new Uint8Array([0, 0x01]),
      palette: new Uint8Array([255, 0, 0, 0, 255, 0]),
      trns: new Uint8Array([0, 200]),
    });
    const cPal4 = captureObjects();
    expect(await embedImageXObject(pal4, cPal4.add)).toBe(2);
    expect(Array.from(zlibInflateSync(cPal4.objs[0]?.data) ?? [])).toEqual([0, 200]);
  });
});

describe("Phase 100-3 #1709: DOCX→PDF total decoded image size cap", () => {
  it("enforces exact-at-limit vs over-limit across multi-image DOCX and skips before inflating", async () => {
    const makeRgba = (w: number, h: number, r: number) => {
      const raw = new Uint8Array(h * (1 + w * 4));
      for (let y = 0; y < h; y++) {
        const base = y * (1 + w * 4) + 1;
        for (let x = 0; x < w; x++) raw.set([r, 64, 128, 255], base + x * 4);
      }
      return buildPng({ width: w, height: h, bitDepth: 8, colorType: 6, rawScanlines: raw });
    };
    const img1 = makeRgba(10, 10, 200); // 400 bytes decoded
    const img2 = makeRgba(10, 10, 100); // 400 bytes decoded
    const img3 = makeRgba(10, 10, 50); // 400 bytes decoded

    // Exact-at-limit for 2 images (800 bytes)
    const docx2 = buildMultiImageDocx([
      { name: "img1.png", data: img1 },
      { name: "img2.png", data: img2 },
    ]);
    const parsed2 = await parseDocxArchive(docx2, "two-imgs.docx");
    const pdf2Text = new TextDecoder("latin1").decode(
      await exportDocxLayoutToPdf(layoutDocxDocument(parsed2).pages, parsed2, {
        maxTotalImageDecodedBytes: 800,
      }),
    );
    expect(parsed2.warnings?.some((w) => w.includes("PDF export skipped")) ?? false).toBe(false);
    expect(pdf2Text).toContain("/Im1 Do");
    expect(pdf2Text).toContain("/Im2 Do");

    // Over-limit on 3rd image: first 2 succeed, 3rd skipped BEFORE decoding with warning.
    const spy = vi.spyOn(globalThis, "DecompressionStream");
    const docx3 = buildMultiImageDocx([
      { name: "img1.png", data: img1 },
      { name: "img2.png", data: img2 },
      { name: "img3.png", data: img3 },
    ]);
    const parsed3 = await parseDocxArchive(docx3, "three-imgs.docx");
    const pdf3Text = new TextDecoder("latin1").decode(
      await exportDocxLayoutToPdf(layoutDocxDocument(parsed3).pages, parsed3, {
        maxTotalImageDecodedBytes: 800,
      }),
    );
    expect(spy).toHaveBeenCalledTimes(2); // img3 was never inflated!
    spy.mockRestore();

    expect(pdf3Text).toContain("/Im1 Do");
    expect(pdf3Text).toContain("/Im2 Do");
    expect(pdf3Text).not.toContain("/Im3 Do");
    expect(pdf3Text).toContain("Image unavailable: img3.png");
    expect(
      parsed3.warnings?.some((w) => w.includes("decoded byte limit") && w.includes("img3.png")),
    ).toBe(true);
  });

  it("keeps normal JPEG and opaque 8-bit PNG output compressed even with zero decode budget", async () => {
    const jpeg = buildMinimalJpeg(4, 4);
    const opaqueRgb = buildPng({
      width: 4,
      height: 4,
      bitDepth: 8,
      colorType: 2,
      rawScanlines: new Uint8Array(4 * (1 + 4 * 3)).fill(120),
    });
    const docx = buildMultiImageDocx([
      { name: "photo.jpg", data: jpeg },
      { name: "opaque.png", data: opaqueRgb },
    ]);
    const parsed = await parseDocxArchive(docx, "normal-imgs.docx");
    const pdf = await exportDocxLayoutToPdf(layoutDocxDocument(parsed).pages, parsed, {
      maxTotalImageDecodedBytes: 0,
    });
    const text = new TextDecoder("latin1").decode(pdf);
    expect(parsed.warnings?.some((w) => w.includes("PDF export skipped")) ?? false).toBe(false);
    expect(text).toContain("/Filter /DCTDecode");
    expect(text).toContain("/Filter /FlateDecode");
    expect(text).toContain("/Im1 Do");
    expect(text).toContain("/Im2 Do");
  });

  it("stops forged PNG headers whose IDAT inflates past remaining decode budget", async () => {
    // Header claims 2x2 RGBA (16 bytes), but IDAT actually inflates to 5000 bytes!
    const forged = buildPng({
      width: 2,
      height: 2,
      bitDepth: 8,
      colorType: 6,
      rawScanlines: new Uint8Array(5000),
    });
    const skips: string[] = [];
    const budget: ImageDecodeBudget = {
      maxTotalBytes: 128,
      usedBytes: 0,
      onSkip: (r) => skips.push(r),
    };
    const c = captureObjects();
    expect(await embedImageXObject(forged, c.add, budget)).toBeNull();
    expect(c.objs).toHaveLength(0);
  });
});

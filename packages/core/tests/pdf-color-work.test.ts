import { describe, expect, it, vi } from "vitest";
import { formatClassicXref } from "../src/pdf-classic-xref.js";
import { colorLimits, PdfColorWork } from "../src/pdf-color-work.js";
import { zlibDeflateSync } from "../src/pdf-flate.js";
import * as inflate from "../src/pdf-flate-inflate.js";
import { convertPdfColorSpace, flattenPdfTransparency } from "../src/pdf-flatten-colors.js";
import { parseIndirectObjects, splitObjectStream } from "../src/pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";

function stream(data: string, entries = "") {
  return `<< ${entries} /Length ${data.length} >>\nstream\n${data}\nendstream`;
}

function flate(text: string) {
  return stream(decodeRawLatin1(zlibDeflateSync(encodeRawLatin1(text))), "/Filter /FlateDecode");
}

function page(resources: string) {
  return `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 20 20] /Resources << ${resources} >> /Contents 3 0 R >>`;
}

function pdf(pages: number[], content: string, objects: string[]) {
  const kids = pages.map((id) => `${id} 0 R`).join(" ");
  const bodies = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${kids}] >>`,
    flate(content),
    ...objects,
  ];
  let text = "%PDF-1.7\n%\xe2\xe3\xcf\xd3\n";
  const offsets = new Map<number, number>();
  for (const [i, body] of bodies.entries()) {
    offsets.set(i + 1, text.length);
    text += `${i + 1} 0 obj\n${body}\nendobj\n`;
  }
  const start = text.length;
  text += formatClassicXref(offsets);
  text += `trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return encodeRawLatin1(text);
}

function readStream(bytes: Uint8Array, id: number) {
  const object = parseIndirectObjects(bytes).find((entry) => entry.objectNumber === id);
  if (!object) throw new Error("Missing output object");
  const body = object.bodyBytes;
  const split = splitObjectStream(body);
  if (!split) throw new Error("Missing output stream");
  const dict = decodeRawLatin1(body.subarray(0, split.dictEnd));
  const data = body.subarray(split.dataStart, split.dataEnd);
  const decoded = dict.includes("/FlateDecode") ? inflate.zlibInflateSync(data) : data;
  if (!decoded) throw new Error("Unreadable output stream");
  return { dict, decoded };
}

// Only the page content is compressed. Keep output inspection outside the spy.
function flattenOnce(input: Uint8Array) {
  const calls = vi.spyOn(inflate, "zlibInflateSync");
  try {
    const result = flattenPdfTransparency(input);
    expect(calls).toHaveBeenCalledTimes(1);
    return result;
  } finally {
    calls.mockRestore();
  }
}

const image = "/Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8";
const blueFill = "0 0 1 rg 0 0 20 20 re f";
const drawPhoto = "q 8 0 0 8 0 0 cm /Photo Do Q";

describe("PDF color processing (#1404)", () => {
  it.each([2, 4])("inflates shared content once across %i page resource dictionaries", (count) => {
    const pages: number[] = [];
    const objects: string[] = [];
    for (let i = 0; i < count; i++) {
      const id = 4 + objects.length;
      pages.push(id);
      objects.push(
        page(`/XObject << /Photo ${id + 1} 0 R >>`),
        stream("\xff\x00\x00", `${image} /ColorSpace /DeviceRGB /SMask ${id + 2} 0 R`),
        stream(i % 2 ? "\x80" : "\x00", `${image} /ColorSpace /DeviceGray`),
      );
    }
    const content = [blueFill, "% 0 1 0 rg 0 0 20 20 re f", drawPhoto].join("\n");
    const input = pdf(pages, content, objects);
    const original = input.slice();
    const result = flattenOnce(input);
    expect(result.flattenedCount).toBe(count);
    expect(result.warnings).toEqual([]);
    expect(decodeRawLatin1(readStream(result.bytes, 3).decoded)).toBe(content);
    for (const [i, id] of pages.entries()) {
      const photo = readStream(result.bytes, id + 1);
      expect(photo.dict).not.toContain("/SMask");
      expect([...photo.decoded]).toEqual(i % 2 ? [128, 0, 127] : [0, 0, 255]);
    }
    expect(input).toEqual(original);
  });

  it("replays repeated streams and matches escaped resource names", () => {
    const input = pdf([4], blueFill, [
      page("/XObject << /Photo#201 5 0 R >>").replace(
        "/Contents 3 0 R",
        "/Contents [3 0 R 7 0 R 3 0 R 8 0 R]",
      ),
      stream("\xff\x00\x00", `${image} /ColorSpace /DeviceRGB /SMask 6 0 R`),
      stream("\x00", `${image} /ColorSpace /DeviceGray`),
      stream("1 0 0 rg 0 0 20 20 re f"),
      stream("q 8 0 0 8 0 0 cm /Photo#201 Do Q"),
    ]);
    const result = flattenOnce(input);
    expect(result.flattenedCount).toBe(1);
    expect([...readStream(result.bytes, 5).decoded]).toEqual([0, 0, 255]);
  });

  it("resolves image names through inherited page resources", () => {
    const input = pdf([8], [blueFill, drawPhoto].join("\n"), [
      "<< /Type /Page /Parent 8 0 R /MediaBox [0 0 20 20] /Contents 3 0 R >>",
      stream("\xff\x00\x00", `${image} /ColorSpace /DeviceRGB /SMask 6 0 R`),
      stream("\x00", `${image} /ColorSpace /DeviceGray`),
      "<< /XObject << /Photo 5 0 R >> >>",
      "<< /Type /Pages /Parent 2 0 R /Kids [4 0 R] /Count 1 /Resources 7 0 R >>",
    ]);
    const result = flattenOnce(input);
    expect([...readStream(result.bytes, 5).decoded]).toEqual([0, 0, 255]);
  });

  it("reads a page once and retains a mask where another image was already painted", () => {
    const content = [blueFill, drawPhoto, "q 8 0 0 8 0 0 cm /Overlay Do Q"].join("\n");
    const input = pdf([4], content, [
      page("/XObject << /Photo 5 0 R /Overlay 6 0 R >>"),
      stream("\xff\x00\x00", `${image} /ColorSpace /DeviceRGB /SMask 7 0 R`),
      stream("\x00\xff\x00", `${image} /ColorSpace /DeviceRGB /SMask 7 0 R`),
      stream("\x80", `${image} /ColorSpace /DeviceGray`),
    ]);
    const result = flattenOnce(input);
    expect(result.flattenedCount).toBe(1);
    expect([...readStream(result.bytes, 5).decoded]).toEqual([128, 0, 127]);
    const overlay = readStream(result.bytes, 6);
    expect(overlay.dict).toContain("/SMask 7 0 R");
    expect([...overlay.decoded]).toEqual([0, 255, 0]);
    expect([...readStream(result.bytes, 7).decoded]).toEqual([128]);
  });

  it.each([
    ["grayscale", "0.213 g", "0.072 G"],
    ["cmyk", "0.000 1.000 1.000 0.000 k", "1.000 1.000 0.000 0.000 K"],
  ] as const)("converts only real fill and stroke operators to %s", (target, fill, stroke) => {
    const content = (fillOp: string, strokeOp: string) =>
      [
        "q",
        "% Example 0 1 0 rg",
        fillOp,
        strokeOp,
        "1 2 10 10 re B",
        "BT /F0 12 Tf (Ink \\(1 0 0 rg\\), 0 1 0 RG) Tj ET",
        "/Red#201#200#200#20rg MP",
        "/RG MP",
        "Q",
      ].join("\n");
    const input = pdf([4], content("1 0 0 rg", "0 0 1 RG"), [
      page("/Font << /F0 5 0 R >>"),
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]);
    const original = input.slice();
    const result = convertPdfColorSpace(input, target);
    expect(result.convertedOperatorCount).toBe(2);
    expect(result.unconvertedCount).toBe(0);
    expect(result.warnings).toEqual([]);
    expect(decodeRawLatin1(readStream(result.bytes, 3).decoded)).toBe(content(fill, stroke));
    expect(input).toEqual(original);
  });
});

describe("per-document color work", () => {
  it.each(["contentBytes", "steps", "imageBytes", "events", "resourceBytes"] as const)(
    "accepts exactly the %s limit and rejects one more unit",
    (kind) => {
      const work = new PdfColorWork();
      const limit = colorLimits[kind];
      work.spend(kind, limit);
      expect(() => work.spend(kind)).toThrowError(
        expect.objectContaining({
          name: "VellumError",
          code: "PDF_COLOR_LIMIT_EXCEEDED",
          details: { kind, limit },
        }),
      );
    },
  );

  it.each(["inputBytes", "objects"] as const)("checks %s before converting", (kind) => {
    const work = new PdfColorWork();
    work.check(kind, colorLimits[kind]);
    expect(() => work.check(kind, colorLimits[kind] + 1)).toThrowError(
      expect.objectContaining({
        code: "PDF_COLOR_LIMIT_EXCEEDED",
        details: { kind, limit: colorLimits[kind] },
      }),
    );
  });

  it("counts bytes emitted by a compressed drawing across streams", () => {
    const work = new PdfColorWork();
    const data = zlibDeflateSync(encodeRawLatin1(blueFill));
    work.spend("contentBytes", colorLimits.contentBytes - blueFill.length);
    expect(work.content(data, true)).toBe(blueFill);
    expect(() => work.content(data, true)).toThrowError(
      expect.objectContaining({
        code: "PDF_COLOR_LIMIT_EXCEEDED",
        details: { kind: "contentBytes", limit: colorLimits.contentBytes },
      }),
    );
  });

  it.each([
    ["steps", (input: Uint8Array) => convertPdfColorSpace(input, "grayscale")],
    ["events", flattenPdfTransparency],
  ] as const)(
    "stops the public operation at the %s limit and resets on the next document",
    (kind, transform) => {
      function document(content: string) {
        return pdf([4], content, [
          page("/XObject << /Photo 5 0 R >>"),
          stream("\xff\x00\x00", `${image} /ColorSpace /DeviceRGB /SMask 6 0 R`),
          stream("\x00", `${image} /ColorSpace /DeviceGray`),
        ]);
      }
      const input = document("q Q\n".repeat(colorLimits[kind] / 2 + 1) + drawPhoto);
      const original = input.slice();
      expect(() => transform(input)).toThrowError(
        expect.objectContaining({
          name: "VellumError",
          code: "PDF_COLOR_LIMIT_EXCEEDED",
          details: { kind, limit: colorLimits[kind] },
        }),
      );
      expect(input.every((v, i) => v === original[i])).toBe(true);
      expect(transform(document(`${blueFill}\n${drawPhoto}`)).warnings).toEqual([]);
    },
  );
});

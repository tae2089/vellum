import { deflateSync, inflateSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { colorLimits, PdfColorWork } from "../src/pdf-color-work.js";
import { drawingOperators } from "../src/pdf-drawing-operators.js";
import { inlineGray } from "../src/pdf-inline-gray.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";

const before = "q 6 0 0 6 0 0 cm\n";
const after = "\nQ 1 0 0 rg";
const rgb = "BI /W 1 /H 1 /BPC 8 /CS /RGB ID \xff\x00\x00 EI";

function convert(image: string) {
  const text = before + image + after;
  const result = inlineGray(text, before.length, new PdfColorWork());
  expect(text.slice(result.end)).toBe(after);
  return result;
}

describe("inline grayscale conversion (#1435)", () => {
  it("preserves unrelated entries, comments, CRLF and a leading whitespace sample", () => {
    const prefix = "BI /Width 4 /Height 1 /BitsPerComponent 8 % ID and /DeviceRGB\n/ColorSpace ";
    const suffix = " /Interpolate false /Intent /RelativeColorimetric ID\r\n";
    const source = `${prefix}/DeviceRGB${suffix}   \xff\x00\x00\x00\xff\x00\x00\x00\xff\r\nEI`;
    const result = convert(source);
    expect(result.warning).toBeUndefined();
    expect(result.replacement).toBe(`${prefix}/DeviceGray${suffix} \x36\xb6\x12\r\nEI`);
  });

  it("does not treat a whitespace-delimited EI inside raw pixel bytes as the end", () => {
    const result = convert("BI /W 2 /H 1 /BPC 8 /CS /RGB ID  EI \x00\xff EI");
    expect(result.replacement).toBe("BI /W 2 /H 1 /BPC 8 /CS /DeviceGray ID \x3d\x19 EI");
  });

  it("resumes at the next image and painting operators without tokenizing samples", () => {
    const mask = "BI /W 9 /H 1 /IM true ID \x4f\x80 EI";
    const text = `${before}${mask}\n${rgb}${after}`;
    const work = new PdfColorWork();
    const commands = [...drawingOperators(text, work, (at) => inlineGray(text, at, work))];
    expect(commands.map(({ op }) => op)).toEqual(["q", "cm", "BI", "BI", "Q", "rg"]);
    const images = commands.filter(({ op }) => op === "BI");
    expect(text.slice(images[0].start, images[0].end)).toBe(mask);
    expect(images[0].inline?.replacement).toBeUndefined();
    expect(text.slice(images[1].start, images[1].end)).toBe(rgb);
    expect(images[1].inline?.replacement).toContain("/DeviceGray");
  });

  it.each(["/CMYK", "/DeviceCMYK"])("converts raw %s red, white and black samples", (space) => {
    const pixels = "\x00\xff\xff\x00\x00\x00\x00\x00\x00\x00\x00\xff";
    const result = convert(`BI /CS ${space} /W 3 /H 1 /BPC 8 ID ${pixels}\nEI`);
    expect(result.replacement).toBe("BI /CS /DeviceGray /W 3 /H 1 /BPC 8 ID \x36\xff\x00\nEI");
  });

  it.each(["/AHx", "/ASCIIHexDecode", "[ /AHx ]"])(
    "retains %s and handles odd hex digits",
    (filter) => {
      const entries = `/W 2 /H 1 /BPC 8 /F ${filter} /CS`;
      const result = convert(`BI ${entries} /RGB ID ff 00 00\n00 ff 0> EI`);
      expect(result.replacement).toBe(`BI ${entries} /DeviceGray ID 36B6> EI`);
    },
  );

  it.each(["/Fl", "/FlateDecode", "[/Fl]"])(
    "re-encodes %s pixels using the exact zlib boundary",
    (filter) => {
      const encoded = deflateSync(Uint8Array.of(0, 255, 255, 0, 0, 0, 0, 255));
      const header = `BI /W 2 /H 1 /F ${filter} /BPC 8 /CS /CMYK ID\n`;
      const source = `${before}${header}${decodeRawLatin1(encoded)}\nEI${after}`;
      const bytes = encodeRawLatin1(source);
      const original = bytes.slice();
      const data = vi.fn(() => bytes);
      const result = inlineGray(source, before.length, new PdfColorWork(), data);
      expect(source.slice(result.end)).toBe(after);
      expect(result.warning).toBeUndefined();
      expect(data).toHaveBeenCalledTimes(1);
      expect(bytes).toEqual(original);
      const grayHeader = header.replace("/CMYK", "/DeviceGray");
      const output = result.replacement ?? "";
      expect(output.startsWith(grayHeader)).toBe(true);
      expect(output.endsWith("\nEI")).toBe(true);
      const samples = inflateSync(encodeRawLatin1(output.slice(grayHeader.length, -3)));
      expect([...samples]).toEqual([54, 0]);
    },
  );

  it("recognizes the end of a stored deflate block containing EI sample bytes", () => {
    const stored = deflateSync(encodeRawLatin1(" EI \x00\xff"), { level: 0 });
    const result = convert(`BI /W 2 /H 1 /BPC 8 /CS /RGB /F /Fl ID ${decodeRawLatin1(stored)} EI`);
    expect(result.warning).toBeUndefined();
    expect(result.replacement).toContain("/CS /DeviceGray");
  });

  it.each([
    "BI /W 2 /H 1 /CS /G /BPC 8 ID \x00\xff EI",
    "BI /W 1 /H 1 /ColorSpace /DeviceGray /BPC 8 /F /AHx ID 80> EI",
    "BI /W 9 /H 2 /IM true ID \x4f\x80\x12\x00 EI",
    "BI /W 3 /H 1 /ImageMask true /BitsPerComponent 1 /Decode [1 0] ID \x80 EI",
  ])("leaves a grayscale image or row-padded mask intact (case %#)", (image) => {
    expect(convert(image)).toEqual({ end: before.length + image.length });
  });

  it.each([
    "BI /W 1 /H 1 /CS /RGB /BPC 4 ID \xf0\x00 EI",
    "BI /W 1 /H 1 /CS /RGB /BPC 8 /D [1 0 1 0 1 0] ID \x00\x00\x00 EI",
  ])("skips an unsupported conversion but can continue after the image (case %#)", (image) => {
    const result = convert(image);
    expect(result.replacement).toBeUndefined();
    expect(result.warning).toBeTruthy();
  });

  it("keeps the rest of the stream when the image boundary cannot be verified", () => {
    const source = `BI /W 1 /H 1 /CS /CMYK /BPC 8 /F /A85 ID z~> EI${after}`;
    const result = inlineGray(source, 0, new PdfColorWork());
    expect(result).toEqual({ end: source.length, warning: expect.any(String), uncertain: true });
    expect(result.warning).not.toContain("z~>");
  });

  it("accounts for decoded image bytes across calls in the same document", () => {
    const work = new PdfColorWork();
    work.spend("imageBytes", colorLimits.imageBytes - 3);
    expect(inlineGray(rgb, 0, work).replacement).toBeDefined();
    expect(() => inlineGray(rgb, 0, work)).toThrowError(
      expect.objectContaining({ name: "VellumError", code: "PDF_COLOR_LIMIT_EXCEEDED" }),
    );
  });
});

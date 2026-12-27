import { describe, expect, it } from "vitest";
import { formatClassicXref } from "../src/pdf-classic-xref.js";
import { zlibInflateSync } from "../src/pdf-flate-inflate.js";
import { convertPdfColorSpace } from "../src/pdf-flatten-colors.js";
import { parseIndirectObjects, splitObjectStream } from "../src/pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";

const fn = "<< /FunctionType 2 /Domain [0 1] /C0 [1 1 1] /C1 [1 0 0] /N 2 >>";
const sep = "[/Separation /Coral /DeviceRGB 7 0 R]";
const resources = "<< /ColorSpace << /Sp#6Ft 6 0 R >> >>";
const image = "/Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace ";
function stream(data: string, attrs = "") {
  return `<< ${attrs} /Length ${data.length} >>\nstream\n${data}\nendstream`;
}

function fixture(
  first: string,
  second = "",
  extra: string[] = [],
  space = sep,
  secondPage = false,
) {
  const bodies = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [3 0 R ${secondPage ? "8 0 R" : ""}] /Count ${secondPage ? 2 : 1} /Resources ${resources} >>`,
    "<< /Type /Page /MediaBox [0 0 32 32] /Parent 2 0 R /Contents [4 0 R 5 0 R] >>",
    stream(first),
    stream(second),
    space,
    fn,
    ...extra,
  ];
  const offsets = new Map<number, number>();
  let text = "%PDF-1.7\n";
  for (const [index, body] of bodies.entries()) {
    offsets.set(index + 1, text.length);
    text += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }
  const start = text.length;
  text +=
    formatClassicXref(offsets) +
    `trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return encodeRawLatin1(text);
}
function inspect(bytes: Uint8Array, id: number) {
  const obj = parseIndirectObjects(bytes).find((o) => o.objectNumber === id);
  if (!obj) throw new Error("Missing object");
  const split = splitObjectStream(obj.bodyBytes);
  if (!split) throw new Error("Missing stream");
  const dict = decodeRawLatin1(obj.bodyBytes.subarray(0, split.dictEnd));
  const data = obj.bodyBytes.subarray(split.dataStart, split.dataEnd);
  const samples = dict.includes("/FlateDecode") ? zlibInflateSync(data) : data;
  if (!samples) throw new Error("Inflate failed");
  return { dict, data: decodeRawLatin1(samples) };
}
describe("print grayscale (#1435)", () => {
  it("tracks independent stroke and fill state through q/Q, across streams and escaped names", () => {
    const input = fixture(
      "q/Spot cs /DeviceCMYK CS 0 1 1 0 SCN q 0 0 0 1 k",
      "Q .5 scn 1 0 0 0 SC Q (1 0 0 0 k) Tj",
    );
    const copy = input.slice();
    const result = convertPdfColorSpace(input, "grayscale");
    expect(input).toEqual(copy);
    expect(result.warnings).toEqual([]);
    expect(inspect(result.bytes, 4).data).toBe("q 0.213 g /DeviceCMYK CS 0.213 G q 0.000 g");
    expect(inspect(result.bytes, 5).data).toBe("Q 0.803 g 0.787 G Q (1 0 0 0 k) Tj");
  });

  it("resolves Form-specific Separation resources, range and CMYK alternates", () => {
    const blue =
      "[/Separation /Blue /DeviceCMYK << /FunctionType 2 /Domain [0 1] /Range [0 1 0 1 0 1 0 1] /C0 [0 0 0 0] /C1 [1 1 0 0] /N 1 >>]";
    const form = stream(
      "q/Spot CS 1 SCN .5 SC Q",
      "/Subtype /Form /BBox [0 0 20 20] /Resources 9 0 R",
    );
    const input = fixture("1 1 0 0 K", "/Spot cs 0 scn", [
      form,
      "<< /ColorSpace 10 0 R >>",
      `<< /Spot ${blue} >>`,
    ]);
    const out = convertPdfColorSpace(input, "grayscale");
    expect(out.warnings).toEqual([]);
    expect(inspect(out.bytes, 4).data).toBe("0.072 G");
    expect(inspect(out.bytes, 5).data).toBe("0.213 g 1.000 g");
    expect(inspect(out.bytes, 8).data).toBe("q 0.072 G 0.072 G 0.536 G Q");
  });

  it.each([
    "[/Indexed /DeviceRGB 1 <FFFFFF0000FF>]",
    "[/Separation /Blue /DeviceRGB << /FunctionType 4 >>]",
    "/Pattern",
  ])("keeps unsupported %s and reports its stream", (space) => {
    const input = fixture("q /Spot cs 1 scn Q 1 0 0 rg", "", [], space);
    const out = convertPdfColorSpace(input, "grayscale");
    expect(out.warnings).toEqual([expect.stringContaining("Object 4")]);
    expect(out.unconvertedCount).toBe(1);
    expect(inspect(out.bytes, 4).data).toBe("q /Spot cs 1 scn Q 0.213 g");
  });

  it("keeps connected streams when inline data has no reliable boundary", () => {
    const first = "/Spot cs .2 scn BI /W 1 /H 1 /BPC 8 /CS /RGB /F /A85 ID z~> EI .8 scn";
    const second = ".3 scn";
    const out = convertPdfColorSpace(fixture(first, second), "grayscale");
    expect(out.convertedOperatorCount).toBe(0);
    expect(out.warnings[0]).toContain("inline");
    expect(inspect(out.bytes, 4).data).toBe(first);
    expect(inspect(out.bytes, 5).data).toBe(second);
  });

  it("keeps both pages when a shared stream requires different colors", () => {
    const other =
      "<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /ColorSpace << /Spot /DeviceGray >> >> >>";
    const first = "/Spot cs 1 scn";
    const out = convertPdfColorSpace(fixture(first, "", [other], sep, true), "grayscale");
    expect(inspect(out.bytes, 4).data).toBe(first);
    expect(out.warnings[0]).toContain("shared");
  });

  it("converts CMYK and Separation image samples and retains explicit decode tables and indirect masks", () => {
    const red = "\x00\xff\xff\x00";
    const input = fixture("0 g", "", [
      stream(red, `${image}/DeviceCMYK`),
      stream("\xff", `${image}6 0 R`),
      stream(red, `${image}/DeviceCMYK /Decode [1 0 1 0 1 0 1 0]`),
      stream(red, `${image}/DeviceCMYK /Mask 12 0 R`),
      "[0 0 0 0 0 0 0 0]",
    ]);
    const out = convertPdfColorSpace(input, "grayscale");
    for (const id of [8, 9]) {
      const { dict, data } = inspect(out.bytes, id);
      expect(dict).toContain("/DeviceGray");
      expect(data).toBe("\x36");
    }
    for (const id of [10, 11]) expect(inspect(out.bytes, id).data).toBe(red);
    expect(out.unconvertedCount).toBe(2);
    expect(out.warnings).toHaveLength(2);
  });
});

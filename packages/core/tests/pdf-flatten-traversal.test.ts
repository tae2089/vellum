import { describe, expect, it, vi } from "vitest";
import { formatClassicXref } from "../src/pdf-classic-xref.js";
import { zlibInflateSync } from "../src/pdf-flate-inflate.js";
import { collectContentStreamIds } from "../src/pdf-flatten-bg.js";
import { convertPdfColorSpace, flattenPdfTransparency } from "../src/pdf-flatten-colors.js";
import { parseIndirectObjects, splitObjectStream } from "../src/pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { MAX_PDF_TREE_DEPTH } from "../src/pdf-traversal.js";

function stream(data: string, dictionary = "") {
  return `<< ${dictionary} /Length ${data.length} >>\nstream\n${data}\nendstream`;
}

// A transparent red pixel painted over a blue fill. The fill precedes the
// image in the /Contents array even though the image command has a lower ID.
function transparentPage(depth: number) {
  let text = "%PDF-1.7\n%\xe2\xe3\xcf\xd3\n";
  const offsets = new Map<number, number>();
  function object(id: number, body: string) {
    offsets.set(id, text.length);
    text += `${id} 0 obj\n${body}\nendobj\n`;
  }
  object(1, "<< /Type /Catalog /Pages 2 0 R >>");
  object(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  const contents = depth === 1 ? "[7 0 R 6 0 R]" : "7 0 R";
  object(
    3,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] /Resources << /XObject << /Im 4 0 R >> >> /Contents ${contents} >>`,
  );
  const image = "/Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8";
  object(4, stream("\xff\x00\x00", `${image} /ColorSpace /DeviceRGB /SMask 5 0 R`));
  object(5, stream("\x00", `${image} /ColorSpace /DeviceGray`));
  object(6, stream("q /Im Do Q"));
  // For depth >= 2, follow indirect arrays before the two drawing streams.
  const fillId = 6 + depth;
  for (let id = 7; id < fillId; id++) {
    object(id, id === 7 ? "[8 0 R 6 0 R]" : `[${id + 1} 0 R]`);
  }
  object(fillId, stream("0 0 1 rg 0 0 10 10 re f"));
  const offset = text.length;
  text += formatClassicXref(offsets);
  text += `trailer\n<< /Size ${fillId + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
  return encodeRawLatin1(text);
}

function colorOfFlattenedPixel(bytes: Uint8Array) {
  const image = parseIndirectObjects(bytes).find((obj) => obj.objectNumber === 4);
  if (!image) throw new Error("Expected image");
  const split = splitObjectStream(image.bodyBytes);
  if (!split) throw new Error("Expected image stream");
  return zlibInflateSync(image.bodyBytes.subarray(split.dataStart, split.dataEnd));
}

describe("bounded PDF content traversal (#1332)", () => {
  it.each([1, 2, MAX_PDF_TREE_DEPTH])("preserves painting order at depth %i", (depth) => {
    const bytes = transparentPage(depth);
    const original = bytes.slice();
    const result = flattenPdfTransparency(bytes);
    expect(result.flattenedCount).toBe(1);
    expect(colorOfFlattenedPixel(result.bytes)).toEqual(new Uint8Array([0, 0, 255]));
    const gray = convertPdfColorSpace(bytes, "grayscale");
    expect(gray.convertedOperatorCount).toBe(2); // RGB image and blue fill
    expect(decodeRawLatin1(gray.bytes)).toContain("0.072 g 0 0 10 10 re f");
    expect(bytes).toEqual(original);
  });

  it("visits shared indirect content only once across pages", () => {
    const objects = new Map(
      parseIndirectObjects(transparentPage(2)).map((obj) => [obj.objectNumber, obj]),
    );
    objects.set(9, {
      objectNumber: 9,
      generationNumber: 0,
      bodyBytes: encodeRawLatin1("<< /Type /Page /Parent 2 0 R /Contents 7 0 R >>"),
    });
    const get = vi.spyOn(objects, "get");
    expect([...collectContentStreamIds(objects)]).toEqual([8, 6]);
    expect(get.mock.calls.map(([id]) => id)).toEqual([7, 8, 6]);
  });

  it.each([
    ["flattening", flattenPdfTransparency],
    ["color conversion", (bytes: Uint8Array) => convertPdfColorSpace(bytes, "grayscale")],
  ] as const)("stops %s beyond the limit and leaves the source unchanged", (_, transform) => {
    const bytes = transparentPage(MAX_PDF_TREE_DEPTH + 1);
    const original = bytes.slice();
    expect(() => transform(bytes)).toThrowError(
      expect.objectContaining({
        name: "VellumError",
        code: "PDF_STRUCTURE_LIMIT_EXCEEDED",
        details: { limit: MAX_PDF_TREE_DEPTH },
      }),
    );
    expect(bytes).toEqual(original);
  });
});

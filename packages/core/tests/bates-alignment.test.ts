import { describe, expect, it } from "vitest";
import { buildKoreanTestFont } from "../../../tests/e2e/korean-font-fixture.js";
import { applyHeadersFootersAndBates, type BatesStampOptions } from "../src/pdf-bates-stamp.js";
import { decodeRawLatin1 } from "../src/pdf-raw-latin1.js";

// The visible page is 540 x 700 pt and has a nonzero origin. The inherited
// rotation and crop box must both be respected when placing the overlay.
function croppedPage(rotate: number) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 612 792] /CropBox [30 40 570 740] /Rotate ${rotate} >>`,
    "<< /Type /Page /Parent 2 0 R >>",
  ];
  let pdf = "%PDF-1.4\n";
  const entries = ["0000000000 65535 f "];
  for (const [index, body] of objects.entries()) {
    entries.push(`${String(pdf.length).padStart(10, "0")} 00000 n `);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }
  const offset = pdf.length;
  pdf += `xref\n0 ${entries.length}\n${entries.join("\n")}\n`;
  pdf += `trailer\n<< /Size ${entries.length} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

const fontSize = 20;
const margin = 21;
const right = 540 - margin;
const top = 700 - margin;

function stamp(options: BatesStampOptions, rotate = 0) {
  const result = applyHeadersFootersAndBates(croppedPage(rotate), {
    fontSize,
    marginPt: margin,
    ...options,
  });
  expect(result.warnings).toEqual([]);
  const pdf = decodeRawLatin1(result.bytes);
  const matrix = /1 0 0 1 ([-\d.]+) ([-\d.]+) Tm (\([^)]*\)|<[\dA-F]+>) Tj/g;
  const draws = Array.from(pdf.matchAll(matrix), ([, x, y, text]) => ({
    x: Number(x),
    y: Number(y),
    text,
  }));
  return { pdf, draws, labels: result.batesLabels };
}

describe("header, footer and Bates alignment in the PDF text matrices (#1444)", () => {
  // Helvetica advances are in 1/1000 em. Each line fits within both margins.
  it.each([
    { text: "W".repeat(16) + "M".repeat(8), units: 16 * 944 + 8 * 833 },
    { text: "i".repeat(24), units: 24 * 222 },
    { text: "0123456789", units: 10 * 556 },
  ])("aligns the last glyph advance of $text with the right margin", ({ text, units }) => {
    const { pdf, draws } = stamp({ headerRight: text });
    expect(pdf).toContain("/BaseFont /Helvetica");
    expect(draws).toHaveLength(1);
    expect(draws[0]).toMatchObject({ text: `(${text})`, y: top });
    expect(draws[0].x + (units * fontSize) / 1000).toBeCloseTo(right, 2);
    expect(draws[0].x).toBeGreaterThanOrEqual(margin);
  });

  it("centers the rendered width after token expansion and leaves left anchors unchanged", () => {
    const { draws } = stamp({
      headerLeft: "WW",
      headerCenter: "MWi",
      footerLeft: "ii",
      footerCenter: "{page}W{total}",
      footerRight: "Mii",
    });
    expect(draws).toContainEqual({ text: "(WW)", x: margin, y: top });
    expect(draws).toContainEqual({ text: "(ii)", x: margin, y: margin });
    expect(draws).toContainEqual({ text: "(MWi)", x: 270 - 19.99, y: top });
    expect(draws).toContainEqual({ text: "(1W1)", x: 270 - 20.56, y: margin });
    expect(draws).toContainEqual({ text: "(Mii)", x: right - 25.54, y: margin });
  });

  it("rejects an empty line area instead of drawing outside the page", () => {
    expect(() => stamp({ marginPt: 270, headerRight: "Wide" })).toThrowError(
      expect.objectContaining({ code: "PAGE_OPERATION_FAILED" }),
    );
  });

  it("measures the same replacement text written for a missing font", () => {
    const { bytes, warnings } = applyHeadersFootersAndBates(croppedPage(0), {
      headerRight: "율😀",
      fontSize,
      marginPt: margin,
    });
    expect(warnings.some((message) => message.includes("Non-ASCII"))).toBe(true);
    expect(decodeRawLatin1(bytes)).toContain("1 0 0 1 496.76 679.00 Tm (??) Tj");
  });

  it("scales only an oversized line and preserves its aspect ratio", () => {
    const { pdf, draws } = stamp({ headerRight: "W".repeat(40), footerRight: "9" });
    const scaled = /([\d.]+) 0 0 ([\d.]+) ([\d.]+) ([\d.]+) Tm \(W{40}\) Tj/.exec(pdf);
    expect(scaled).not.toBeNull();
    const [, sx, sy, x, y] = scaled ?? [];
    expect(sx).toBe(sy);
    expect(Number(x)).toBe(margin);
    expect(Number(y)).toBe(top);
    expect(Number(x) + (40 * fontSize * 944 * Number(sx)) / 1000).toBeCloseTo(right, 4);
    expect(draws).toEqual([{ text: "(9)", x: right - 11.12, y: margin }]);
  });

  it.each([false, true])("measures the formatted Bates label (in template: %s)", (embedded) => {
    const { labels, draws } = stamp({
      fontSize: 10,
      marginPt: 35,
      prefix: "W",
      startNumber: 42,
      digits: 5,
      suffix: "i",
      position: "bottom-right",
      footerRight: embedded ? "M{bates}" : undefined,
    });
    expect(labels).toEqual(["W00042i"]);
    expect(draws).toHaveLength(1);
    expect(draws[0].text).toBe(embedded ? "(MW00042i)" : "(W00042i)");
    const units = (embedded ? 833 : 0) + 944 + 5 * 556 + 222;
    expect(draws[0].x + units / 100).toBeCloseTo(540 - 35, 2);
    expect(draws[0].y).toBe(35);
  });

  it.each([
    { rotate: 0, width: 540, height: 700, cm: [1, 0, 0, 1, 30, 40] },
    { rotate: 90, width: 700, height: 540, cm: [0, 1, -1, 0, 570, 40] },
    { rotate: 180, width: 540, height: 700, cm: [-1, 0, 0, -1, 570, 740] },
    { rotate: 270, width: 700, height: 540, cm: [0, -1, 1, 0, 30, 740] },
  ])("measures from the visual CropBox for Rotate $rotate", ({ rotate, width, height, cm }) => {
    const { pdf, draws } = stamp({ headerRight: "WW", footerCenter: "ii" }, rotate);
    const matrix = /([-\d. ]+) cm\b/.exec(pdf)?.[1].trim().split(/\s+/).map(Number);
    expect(matrix).toEqual(cm);
    expect(draws).toContainEqual({ text: "(WW)", x: width - margin - 37.76, y: height - margin });
    expect(draws).toContainEqual({ text: "(ii)", x: width / 2 - 4.44, y: margin });
  });

  it("uses the embedded TrueType advances for Hangul and Latin in the same line", () => {
    const { pdf, draws } = stamp({
      ttfFontBytes: buildKoreanTestFont(),
      headerRight: "한Ab1",
      footerCenter: "글2",
    });
    expect(pdf).toContain("/Subtype /CIDFontType2");
    expect(draws).toHaveLength(2);
    // The fixture's hmtx uses 1000 for Hangul and 600 for Latin and digits.
    const widths = new Map(
      Array.from(pdf.matchAll(/(\d+) \[(\d+)\]/g), ([, id, width]) => [Number(id), Number(width)]),
    );
    const advances = (hex: string) =>
      hex.match(/[\dA-F]{4}/g)?.map((id) => widths.get(Number.parseInt(id, 16)));
    const header = draws.find((item) => item.y === top);
    const footer = draws.find((item) => item.y === margin);
    if (!header || !footer) throw new Error("Expected a header and a footer text matrix");
    expect(advances(header.text)).toEqual([1000, 600, 600, 600]);
    expect(advances(footer.text)).toEqual([1000, 600]);
    expect(header.x).toBe(right - 56);
    expect(footer.x).toBe(270 - 16);
  });
});

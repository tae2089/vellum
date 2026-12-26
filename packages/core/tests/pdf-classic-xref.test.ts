import { describe, expect, it } from "vitest";
import {
  assertPdfObjectNumber,
  formatClassicXref,
  MAX_PDF_OBJECT_NUMBER,
} from "../src/pdf-classic-xref.js";
import { convertPdfColorSpace, flattenPdfTransparency } from "../src/pdf-flatten-colors.js";
import { optimizePdfBytes, optimizePdfBytesAsync } from "../src/pdf-optimizer.js";
import { applyWasmStreamDedup, deduplicatePdfStreams } from "../src/pdf-optimizer-gc.js";
import { sanitizePdfDocument } from "../src/pdf-pii-sanitize.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { convertToPdfA2b } from "../src/pdfa-converter.js";

const limitError = expect.objectContaining({
  name: "VellumError",
  code: "PDF_OBJECT_NUMBER_OUT_OF_RANGE",
});

function sample(last: number, include = true) {
  let pdf = "%PDF-1.7\n";
  let xref = "xref\n0 5\n0000000000 65535 f \n";
  function add(id: number, generation: number, body: string) {
    xref += `${String(pdf.length).padStart(10, "0")} ${String(generation).padStart(5, "0")} n \n`;
    pdf += `${id} ${generation} obj\n${body}\nendobj\n`;
  }
  add(1, 2, "<< /Type /Catalog /Pages 2 0 R >>");
  add(2, 0, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  const content = include ? ` /Contents ${last} 5 R` : "";
  add(3, 0, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300]${content} >>`);
  add(4, 3, "<< /Title (New edition) >>");
  xref += `${last} 1\n`;
  add(last, 5, "<< /Length 3 >>\nstream\nq Q\nendstream");
  const trailer = `trailer\n<< /Size ${last + 1} /Root 1 2 R /Info 4 3 R >>\nstartxref\n${pdf.length}\n%%EOF\n`;
  return encodeRawLatin1(pdf + xref + trailer);
}

function checkTable(bytes: Uint8Array) {
  const pdf = decodeRawLatin1(bytes);
  const start = Number(/startxref\s+(\d+)\s+%%EOF/.exec(pdf)?.[1]);
  const lines = pdf.slice(start).split("\n");
  expect(lines.shift()).toBe("xref");
  const numbers: number[] = [];
  while (lines[0] !== "trailer") {
    const section = lines.shift();
    expect(section).toMatch(/^\d+ \d+$/);
    const [first, count] = (section ?? "").split(" ").map(Number);
    expect(count).toBeLessThan(15);
    for (let index = 0; index < count; index++) {
      const id = first + index;
      const row = lines.shift() ?? "";
      if (id === 0) {
        expect(row).toBe("0000000000 65535 f ");
      } else {
        expect(row).toMatch(/^\d{10} \d{5} n $/);
        const [offset, generation] = row.split(" ").map(Number);
        expect(pdf.slice(offset, offset + 32)).toMatch(new RegExp(`^${id} ${generation} obj\\b`));
      }
      numbers.push(id);
    }
  }
  expect(numbers[0]).toBe(0);
  expect(numbers).toEqual([...new Set(numbers)].sort((a, b) => a - b));
  const trailer = lines.join("\n");
  expect(trailer).toContain(`/Size ${Math.max(...numbers) + 1} `);
  expect(trailer).toContain("/Root 1 2 R");
  if (trailer.includes("/Info")) expect(trailer).toContain("/Info 4 3 R");
  return numbers;
}

const operations = [
  ["optimize", (bytes: Uint8Array) => optimizePdfBytes(bytes)],
  ["linearize", (bytes: Uint8Array) => optimizePdfBytes(bytes, { linearize: true })],
  ["async", (bytes: Uint8Array) => optimizePdfBytesAsync(bytes, { downsampleDpi: 144 })],
  ["sanitize", (bytes: Uint8Array) => sanitizePdfDocument(bytes)],
  ["PDF/A", (bytes: Uint8Array) => convertToPdfA2b(bytes)],
  ["grayscale", (bytes: Uint8Array) => convertPdfColorSpace(bytes, "grayscale")],
  ["flatten", (bytes: Uint8Array) => flattenPdfTransparency(bytes)],
] as const;

describe("classic PDF cross-reference sections (#1321)", () => {
  it("preserves distinct generations of identical streams after TS and WASM analysis", () => {
    const bodyBytes = encodeRawLatin1("<< /Length 3 >>\nstream\nq Q\nendstream");
    const objects = [
      { objectNumber: 2048, generationNumber: 2, bodyBytes },
      { objectNumber: 4096, generationNumber: 5, bodyBytes },
    ];
    const duplicates = [{ duplicateObj: 4096, canonicalObj: 2048 }];
    expect(deduplicatePdfStreams(objects).objects).toEqual(objects);
    expect(applyWasmStreamDedup(objects, duplicates).objects).toEqual(objects);
  });

  it("orders subsections and preserves the free entry and active generations", () => {
    const table = formatClassicXref(
      new Map([
        [4001, 77],
        [1, 12],
        [4000, 48],
      ]),
      new Map([[4000, 3]]),
    );
    expect(table).toBe(
      "xref\n0 2\n0000000000 65535 f \n0000000012 00000 n \n4000 2\n0000000048 00003 n \n0000000077 00000 n \n",
    );
  });

  it.each([0, -1, 1.5, Number.NaN, MAX_PDF_OBJECT_NUMBER + 1])(
    "rejects invalid object %s",
    (id) => {
      expect(() => assertPdfObjectNumber(id)).toThrowError(limitError);
      expect(() => formatClassicXref(new Map([[id, 12]]))).toThrowError(limitError);
    },
  );

  for (const [name, rewrite] of operations) {
    it(`${name} writes one entry per live object regardless of numbering gaps`, async () => {
      const small = await rewrite(sample(100));
      const large = await rewrite(sample(4096));
      const short = checkTable(small.bytes);
      const wide = checkTable(large.bytes);
      expect(wide).toContain(4096);
      expect(wide).toHaveLength(short.length);
      expect(large.bytes.length - small.bytes.length).toBeLessThan(100);
    });
    it(`${name} checks input numbers before discarding unused objects`, async () => {
      const bytes = sample(MAX_PDF_OBJECT_NUMBER + 1, false);
      const copy = bytes.slice();
      await expect(async () => await rewrite(bytes)).rejects.toThrowError(limitError);
      expect(bytes).toEqual(copy);
    });
  }

  it("allows the highest ID and /Size one larger, but validates newly allocated IDs", () => {
    const bytes = sample(MAX_PDF_OBJECT_NUMBER);
    expect(checkTable(optimizePdfBytes(bytes).bytes)).toEqual([
      0,
      1,
      2,
      3,
      4,
      MAX_PDF_OBJECT_NUMBER,
    ]);
    expect(() => optimizePdfBytes(bytes, { linearize: true })).toThrowError(limitError);
    expect(() => convertToPdfA2b(bytes)).toThrowError(limitError);
  });
});

import { describe, expect, it, vi } from "vitest";
import { VellumError } from "../src/errors.js";
import * as limits from "../src/pdf-data-limits.js";
import { zlibDeflateSync } from "../src/pdf-flate.js";
import { parseAllPdfObjects } from "../src/pdf-objstm.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";

function packed(
  header: string,
  body: string,
  count: number,
  { flate = false, first = header.length } = {},
) {
  const data = header + body;
  const stream = flate ? decodeRawLatin1(zlibDeflateSync(encodeRawLatin1(data))) : data;
  const filter = flate ? " /Filter [/FlateDecode]" : "";
  return (
    `<< /Type /ObjStm /N ${count} /First ${first}${filter} /Length ${stream.length} >>\n` +
    `stream\n${stream}\nendstream`
  );
}

function pdf(...streams: string[]) {
  const objects = streams.map((stream, i) => `${i + 1} 0 obj\n${stream}\nendobj\n`);
  return encodeRawLatin1(`%PDF-1.7\n${objects.join("")}%%EOF\n`);
}

function expectInvalid(bytes: Uint8Array) {
  expect(() => parseAllPdfObjects(bytes)).toThrowError(
    expect.objectContaining({ name: "VellumError", code: "PAGE_OPERATION_FAILED" }),
  );
}

// Scale just one layout limit down to exercise its boundary on small documents
// while leaving the original stream count and inflation limits in effect.
function withSmallLimit(kind: string, productionLimit: number, max: number, run: () => void) {
  const check = limits.checkPdfDataLimit;
  const spy = vi.spyOn(limits, "checkPdfDataLimit").mockImplementation((key, used, limit) => {
    if (key === kind) expect(limit).toBe(productionLimit);
    check(key, used, key === kind ? max : limit);
  });
  try {
    run();
  } finally {
    spy.mockRestore();
  }
}

function expectLimit(bytes: Uint8Array, kind: string, limit: number) {
  const read = () => parseAllPdfObjects(bytes);
  expect(read).toThrowError(VellumError);
  expect(read).toThrowError(
    expect.objectContaining({ code: "PDF_DATA_LIMIT_EXCEEDED", details: { kind, limit } }),
  );
}

describe("PDF object stream layout (#1533)", () => {
  it.each([false, true])("keeps adjacent bodies in offset order (flate = %s)", (flate) => {
    const a = "<< /Type /OCG /Name (First) >>\r\n";
    const b = "[4 0 R]\n";
    const c = "(last)";
    // Object numbers need not be sorted. PDF whitespace and comments are valid separators.
    const header = `12\t0 % layer\r\n10 ${a.length}\0 11 ${a.length + b.length} \n`;
    const result = parseAllPdfObjects(pdf(packed(header, a + b + c, 3, { flate })));
    const entries = new Map(result.map((obj) => [obj.objectNumber, obj]));
    expect(result).toHaveLength(4);
    expect(entries.get(12)?.bodyBytes).toEqual(encodeRawLatin1(a));
    expect(entries.get(10)?.bodyBytes).toEqual(encodeRawLatin1(b));
    expect(entries.get(11)?.bodyBytes).toEqual(encodeRawLatin1(c));
    expect(entries.get(10)?.generationNumber).toBe(0);
  });

  it.each([
    ["first offset is nonzero", "10 1 ", 1],
    ["duplicate offsets", "10 0 11 0 ", 2],
    ["decreasing offsets", "10 0 11 8 12 4 ", 3],
    ["offset at end", "10 0 11 12 ", 2],
    ["offset past end", "10 0 11 13 ", 2],
    ["negative offset", "10 0 11 -4 ", 2],
    ["fractional offset", "10 0 11 4.5 ", 2],
    ["incomplete header", "10 0 11 ", 2],
    ["extra pair", "10 0 11 4 ", 1],
  ] as const)("rejects the entire layout for %s", (_, header, count) => {
    expectInvalid(pdf(packed(header, "(a) (b) (c) ", count)));
  });

  it.each([-1, 0, 8, 9])("rejects /First %i outside the header and body", (first) => {
    expectInvalid(pdf(packed("10 0 ", "(a)", 1, { first, flate: true })));
  });

  it("allows a header exactly at the limit, independent of its compressed length", () => {
    const kind = "object-stream-header-bytes";
    withSmallLimit(kind, 256 * 1024, 8, () => {
      const make = (n: number) => pdf(packed("10 0 ".padEnd(n), "(a)", 1, { flate: true }));
      expect(parseAllPdfObjects(make(8))).toHaveLength(2);
      expectLimit(make(9), kind, 8);
    });
  });

  it("counts only body bytes across all streams, including repeated object numbers", () => {
    const kind = "object-stream-body-bytes";
    withSmallLimit(kind, 48 * 1024 * 1024, 8, () => {
      const first = packed("10 0 ", "(a) ", 1);
      const second = packed("11 0 ", "(b) ", 1, { flate: true });
      expect(parseAllPdfObjects(pdf(first, second))).toHaveLength(4);
      for (const id of [10, 11]) {
        const over = packed(`${id} 0 `, "(bc) ", 1, { flate: true });
        expectLimit(pdf(first, over), kind, 8);
      }
      expect(parseAllPdfObjects(pdf(first, second))).toHaveLength(4);
    });
  });
});

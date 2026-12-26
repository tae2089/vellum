import { describe, expect, it, vi } from "vitest";
import { attachmentFields } from "../src/pdf-attachment-values.js";
import { PdfDataBudget } from "../src/pdf-data-limits.js";
import { zlibDeflateSync } from "../src/pdf-flate.js";
import { MAX_XREF_ROWS, readXrefStream } from "../src/pdf-xref-stream.js";

function read(fields: string, bytes: Uint8Array, budget = new PdfDataBudget("xref-bytes", 128)) {
  const entries: number[][] = [];
  const ok = readXrefStream(
    attachmentFields(`<< /Type /XRef ${fields} >>`),
    bytes,
    budget,
    (...entry) => entries.push(entry),
  );
  return { ok, entries };
}

describe("PDF cross-reference streams (#1523)", () => {
  it("reads the default /Index and unsigned big-endian entries from raw bytes", () => {
    const bytes = Uint8Array.of(
      0,
      0,
      0,
      0,
      0,
      255,
      255,
      1,
      128,
      0,
      0,
      1,
      0,
      4,
      2,
      0,
      0,
      0,
      1,
      0,
      7,
    );
    expect(read("/Size 3 /W [1 4 2]", bytes)).toEqual({
      ok: true,
      entries: [
        [0, 0, 0, 65535],
        [1, 1, 2147483649, 4],
        [2, 2, 1, 7],
      ],
    });
  });

  it("uses type 1 and generation 0 for omitted fields across sparse /Index ranges", () => {
    const bytes = Uint8Array.of(1, 5, 2, 10, 3, 1);
    const dict = "/Filter /FlateDecode /W[0 2 0] /Size 11 /Index[1 2\n 10 1]";
    expect(read(dict, zlibDeflateSync(bytes))).toEqual({
      ok: true,
      entries: [
        [1, 1, 261, 0],
        [2, 1, 522, 0],
        [10, 1, 769, 0],
      ],
    });
  });

  it("preserves offsets beyond 32 bits in wider rows", () => {
    const bytes = Uint8Array.of(0, 0, 0, 1, 0, 0, 0, 7);
    expect(read("/W [0 8 0] /Size 4 /Index [2 1]", bytes)).toEqual({
      ok: true,
      entries: [[2, 1, 4294967303, 0]],
    });
  });

  it("removes PNG Up filter bytes before interpreting the predicted fields", () => {
    const bytes = Uint8Array.of(2, 1, 0, 80, 0, 2, 0, 1, 200, 3, 2, 1, 255, 233, 254);
    const dict =
      "/W [1 2 1] /Size 4 /Index [1 3] /Filter [/FlateDecode] " +
      "/DecodeParms [<< /Predictor 12 /Columns 4 >>]";
    const budget = new PdfDataBudget("xref-bytes", bytes.length);
    expect(read(dict, zlibDeflateSync(bytes), budget)).toEqual({
      ok: true,
      entries: [
        [1, 1, 80, 0],
        [2, 1, 280, 3],
        [3, 2, 1, 1],
      ],
    });
    expect(() => read("/Size 2 /Index [1 1] /W [0 1 0]", Uint8Array.of(5), budget)).toThrowError(
      expect.objectContaining({ code: "PDF_DATA_LIMIT_EXCEEDED" }),
    );
  });

  it("shares a single byte allowance across raw and compressed revisions", () => {
    const budget = new PdfDataBudget("xref-bytes", 3);
    const dict = "/Size 2 /Index [1 1] /W [0 2 0]";
    const bytes = Uint8Array.of(0, 42);
    expect(read(dict, bytes, budget).ok).toBe(true);
    expect(() => read(`${dict} /Filter /FlateDecode`, zlibDeflateSync(bytes), budget)).toThrowError(
      expect.objectContaining({
        code: "PDF_DATA_LIMIT_EXCEEDED",
        details: { kind: "xref-bytes", limit: 3 },
      }),
    );
  });

  it("checks the actual /Index count before decoding a revision with a large /Size", () => {
    const size = MAX_XREF_ROWS + 1;
    const dict = `/Size ${size} /W [0 1 0]`;
    const budget = new PdfDataBudget("xref-bytes", 1);
    const decode = vi.spyOn(budget, "decode");
    expect(() => read(dict, new Uint8Array(), budget)).toThrowError(
      expect.objectContaining({
        code: "PDF_DATA_LIMIT_EXCEEDED",
        details: { kind: "xref-rows", limit: MAX_XREF_ROWS },
      }),
    );
    expect(decode).not.toHaveBeenCalled();
    expect(read(`${dict} /Index [${size - 1} 1]`, Uint8Array.of(42), budget)).toEqual({
      ok: true,
      entries: [[size - 1, 1, 42, 0]],
    });
  });

  it("requires complete PNG rows and supported filters for predictor 15", () => {
    const dict =
      "/Size 2 /Index [1 1] /W [0 2 0] /Filter /FlateDecode " +
      "/DecodeParms << /Predictor 15 /Colors 1 /Columns 2 /BitsPerComponent 8 >>";
    const predicted = (...values: number[]) =>
      read(dict, zlibDeflateSync(Uint8Array.of(...values)));
    expect(predicted(1, 1, 4)).toEqual({ ok: true, entries: [[1, 1, 261, 0]] });
    expect(predicted(1, 1)).toEqual({ ok: false, entries: [] });
    expect(predicted(5, 1, 4)).toEqual({ ok: false, entries: [] });
  });

  it.each([
    ["/Size 2 /W [1 2]", [0, 0, 1, 1, 0, 4]],
    ["/Size 2 /W [0 0 0]", []],
    ["/Size 2 /W [0 1 0] /Index [1]", [1]],
    ["/Size 2 /W [0 1 0] /Index [1 2]", [1, 2]],
    ["/Size 3 /W [0 1 0] /Index [1 1 1 1]", [1, 2]],
    ["/Size 3 /W [0 1 0] /Index [2 1 1 1]", [1, 2]],
    ["/Size 2 /W [0 1 0]", [1]],
    ["/Size 2 /W [0 1 0]", [1, 2, 3]],
    ["/Size 2 /W [1 1 0]", [0, 0, 2, 2]],
    ["/Size 2 /W [1 1 0]", [0, 0, 4, 1]],
    ["/Size 2 /W [0 1 0] /Filter /LZWDecode", [1, 2]],
  ] as const)("does not emit incomplete or ambiguous rows for %s", (dict, values) => {
    expect(read(dict, Uint8Array.from(values))).toEqual({ ok: false, entries: [] });
  });

  it("does not emit any rows when the last value loses integer precision", () => {
    const emit = vi.fn();
    const dict = attachmentFields("<< /Type /XRef /W [0 8 0] /Size 3 /Index [1 2] >>");
    const bytes = Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 9, 0, 32, 0, 0, 0, 0, 0, 1);
    expect(readXrefStream(dict, bytes, new PdfDataBudget("xref-bytes", 16), emit)).toBe(false);
    expect(emit).not.toHaveBeenCalled();
  });
});

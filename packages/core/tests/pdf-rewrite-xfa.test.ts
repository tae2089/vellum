import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { VellumError } from "../src/errors.js";
import * as geometry from "../src/form-pdf-geometry.js";
import { readPdfForRewrite } from "../src/pdf-classic-xref.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { convertXfaToAcroFormPdf } from "../src/xfa-dynamic.js";

// An ordinary incremental catalog can add XFA to an existing PDF whose
// /Pages and /Page dictionaries are only available through a previous /ObjStm.
function sample(compressedBase: boolean, withField = true) {
  let pdf = compressedBase
    ? readFileSync(
        new URL("../../../tests/fixtures/rewrite-streams.pdf", import.meta.url),
        "latin1",
      )
    : "%PDF-1.7\n";
  const prev = /startxref\s+(\d+)/.exec(pdf)?.[1];
  const first = compressedBase ? 11 : 1;
  const pages = compressedBase ? 3 : 1;
  const root = compressedBase ? 11 : 3;
  const offsets: number[] = [];
  function add(body: string) {
    const number = first + offsets.length;
    offsets.push(pdf.length);
    pdf += `${number} 0 obj\n${body}\nendobj\n`;
  }
  if (!compressedBase) {
    add("<< /Type /Pages /Kids [2 0 R] /Count 1 >>");
    add("<< /Type /Page /Parent 1 0 R /MediaBox [0 0 540 360] >>");
  }
  add(`<< /Type /Catalog /Pages ${pages} 0 R /AcroForm << /Fields [] /XFA ${root + 1} 0 R >> >>`);
  const field = withField ? '<field name="total"><ui><textEdit/></ui></field>' : "";
  const xml = `<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><template><subform>${field}</subform></template></xdp:xdp>`;
  add(`<< /Length ${xml.length} >>\nstream\n${xml}\nendstream`);
  const start = pdf.length;
  pdf += `xref\n0 1\n0000000000 65535 f \n${first} ${offsets.length}\n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  const previous = prev ? ` /Prev ${prev}` : "";
  pdf += `trailer\n<< /Size ${root + 2} /Root ${root} 0 R${previous} >>\nstartxref\n${start}\n%%EOF\n`;
  return encodeRawLatin1(pdf);
}

describe("XFA full rewrite (#1149)", () => {
  it("rejects a partial conversion when the page tree lives in an earlier object stream", () => {
    const source = sample(true);
    const original = source.slice();
    expect(readPdfForRewrite(source).compressed).toBe(true);
    expect(() => convertXfaToAcroFormPdf(source)).toThrowError(
      expect.objectContaining({
        name: "VellumError",
        code: "PAGE_OPERATION_FAILED",
        message: expect.stringContaining("XFA conversion"),
      }),
    );
    expect(source).toEqual(original);
  });

  it.each([false, true])("keeps fieldless XFA untouched (compressed base: %s)", (compressed) => {
    const source = sample(compressed, false);
    const original = source.slice();
    const result = convertXfaToAcroFormPdf(source);
    expect(result.convertedCount).toBe(0);
    expect(result.warnings).toHaveLength(1);
    expect(result.bytes).toBe(source);
    expect(source).toEqual(original);
  });

  it("preserves the classic root and converts the form on its original page", () => {
    const source = sample(false);
    const result = convertXfaToAcroFormPdf(source, { total: "42" });
    expect(result.convertedCount).toBe(1);
    const text = decodeRawLatin1(result.bytes);
    expect(text).toContain("/Root 3 0 R");
    expect(text).toContain("/Subtype /Widget");
    expect(text).toContain("/P 2 0 R");
    expect(text).toContain("/V (42)");
    expect(text).not.toContain("/XFA");
  });

  it("propagates a page geometry traversal limit instead of substituting default page sizes", () => {
    const source = sample(false);
    const limit = new VellumError(
      "PDF_STRUCTURE_LIMIT_EXCEEDED",
      "PDF structure is too deeply nested.",
    );
    const resolve = vi.spyOn(geometry, "resolvePageGeometry").mockImplementationOnce(() => {
      throw limit;
    });
    try {
      expect(() => convertXfaToAcroFormPdf(source)).toThrowError(limit);
      expect(resolve).toHaveBeenCalledTimes(1);
    } finally {
      resolve.mockRestore();
    }
  });
});

it("keeps an inherited non-default catalog when a later revision has no Root", () => {
  const pdf = decodeRawLatin1(sample(false));
  const previous = /startxref\s+(\d+)/.exec(pdf)?.[1];
  const next = `xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 5 /Prev ${previous} >>\nstartxref\n${pdf.length}\n%%EOF\n`;
  const saved = convertXfaToAcroFormPdf(encodeRawLatin1(pdf + next));
  expect(saved.convertedCount).toBe(1);
  expect(readPdfForRewrite(saved.bytes).fields.get("Root")).toBe("3 0 R");
});

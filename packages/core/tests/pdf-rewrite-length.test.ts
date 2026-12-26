import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extractPdfAttachments } from "../src/pdf-attachments.js";
import { formatClassicXref } from "../src/pdf-classic-xref.js";
import { convertPdfColorSpace } from "../src/pdf-flatten-colors.js";
import { splitObjectStream } from "../src/pdf-object-parser.js";
import { optimizePdfBytes } from "../src/pdf-optimizer.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { resolveRewriteLengths } from "../src/pdf-rewrite-length.js";

const marker = "ABCendstreamXYZ";
const invalid = expect.objectContaining({ name: "VellumError", code: "PAGE_OPERATION_FAILED" });

function object(objectNumber: number, text: string, generationNumber = 0) {
  return { objectNumber, generationNumber, bodyBytes: encodeRawLatin1(text) };
}

// Use the same file specification for a standalone classic document and
// an incremental update whose original pages are inside an object stream.
function attachmentPdf(compressed: boolean, payload: string, count = payload.length) {
  let text = compressed
    ? readFileSync(
        new URL("../../../tests/fixtures/rewrite-streams.pdf", import.meta.url),
        "latin1",
      )
    : "%PDF-1.7\n";
  const previous = /startxref\s+(\d+)/.exec(text)?.[1];
  const offsets = new Map<number, number>();
  const generations = new Map<number, number>();
  function add(id: number, body: string, generation = 0) {
    offsets.set(id, text.length);
    generations.set(id, generation);
    text += `${id} ${generation} obj\n${body}\nendobj\n`;
  }
  if (!compressed) {
    add(3, "<< /Type /Pages /Kids [4 0 R] /Count 1 >>");
    add(4, "<< /Type /Page /Parent 3 0 R /MediaBox [0 0 595 842] >>");
  }
  add(
    11,
    "<< /Type /Catalog /Pages 3 0 R /Names << /EmbeddedFiles << /Names [(x.txt) 12 0 R] >> >> >>",
  );
  add(12, "<< /Type /Filespec /F (x.txt) /EF << /F 13 0 R >> >>");
  add(13, `<< /Type /EmbeddedFile /Length 14 2 R >>\nstream\n${payload}\nendstream`);
  add(14, `% bytes\n+${count} % byte count`, 2);
  const xref = text.length;
  text += formatClassicXref(offsets, generations);
  const prev = previous ? ` /Prev ${previous}` : "";
  text += `trailer\n<< /Size 15 /Root 11 0 R${prev} >>\nstartxref\n${xref}\n%%EOF\n`;
  return encodeRawLatin1(text);
}

describe("indirect stream lengths for full PDF rewrites (#1149, #1131)", () => {
  it("preserves the original objects for direct lengths and non-stream values", () => {
    const objects = [
      object(1, "<< /Length 15 >>\nstream\nABCendstreamXYZ\nendstream"),
      object(2, "<< /Length 4 0 R >>"),
      object(3, "(/Length 4 0 R)"),
      object(4, "<< /Nested << /Length 5 0 R >> /Length 3 >>\nstream\nq Q\nendstream"),
    ];
    const resolved = resolveRewriteLengths(objects);
    for (const [index, original] of objects.entries()) expect(resolved[index]).toBe(original);
  });

  it("only replaces the outer field and resolves the active generation with comments", () => {
    const fields = "/Params << /Length 7 0 R >> /Label (/Length 3) /Items [/Length (text)]";
    const raw = `% stream\n<< ${fields} /Length 4 % ref\n2 R >>\nstream\n${marker}\nendstream`;
    const input = object(1, raw);
    const count = object(4, "% length\n+15 % bytes\n", 2);
    const [result, kept] = resolveRewriteLengths([input, count]);
    expect(decodeRawLatin1(input.bodyBytes)).toBe(raw);
    expect(kept).toBe(count);
    expect(decodeRawLatin1(result.bodyBytes)).toContain(fields);
    expect(decodeRawLatin1(result.bodyBytes)).toContain("/Length 15 ");
    const split = splitObjectStream(result.bodyBytes);
    expect(split).not.toBeNull();
    expect(result.bodyBytes.subarray(split?.dataStart, split?.dataEnd)).toEqual(
      encodeRawLatin1(marker),
    );
  });

  it("accepts an empty stream", () => {
    const [result] = resolveRewriteLengths([
      object(1, "<< /Length 2 0 R >>\r\nstream\r\n\r\nendstream"),
      object(2, "0"),
    ]);
    expect(decodeRawLatin1(result.bodyBytes)).toContain("/Length 0 ");
  });

  it.each([
    ["missing reference", object(3, "15")],
    ["stale generation", object(2, "15", 1)],
    ["non-integer", object(2, "(15)")],
    ["negative length", object(2, "-15")],
    ["unexpected extra value", object(2, "15 16")],
    ["embedded end marker", object(2, "3")],
    ["excess length", object(2, "17")],
  ] as const)("refuses a %s before rewriting", (_, length) => {
    const input = object(1, `<< /Length 2 0 R >>\nstream\n${marker}\nendstream`);
    expect(() => resolveRewriteLengths([input, length])).toThrowError(invalid);
  });

  for (const compressed of [false, true]) {
    const format = compressed ? "compressed page tree" : "classic page tree";
    it.each([marker, "one\nendstream\nendobj\ntwo\r\n", "\x80\xFFendstream\x00\x90"])(
      `preserves all attachment bytes after optimization and color conversion (${format}) %#`,
      async (payload) => {
        const input = attachmentPdf(compressed, payload);
        const copy = input.slice();
        for (const { bytes } of [
          optimizePdfBytes(input),
          convertPdfColorSpace(input, "grayscale"),
        ]) {
          expect(bytes).not.toBe(input);
          expect(decodeRawLatin1(bytes)).not.toContain("/Length 14 2 R");
          const files = await extractPdfAttachments(bytes);
          expect(files).toHaveLength(1);
          expect(files[0].data).toEqual(encodeRawLatin1(payload));
        }
        expect(input).toEqual(copy);
      },
    );
    it(`rejects a truncated attachment in both public writers (${format})`, () => {
      const input = attachmentPdf(compressed, marker, 3);
      const copy = input.slice();
      expect(() => optimizePdfBytes(input)).toThrowError(invalid);
      expect(() => convertPdfColorSpace(input, "grayscale")).toThrowError(invalid);
      expect(input).toEqual(copy);
    });
  }
});

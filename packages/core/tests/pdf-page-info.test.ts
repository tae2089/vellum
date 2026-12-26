import { describe, expect, it } from "vitest";
import {
  attachmentDictionary,
  attachmentFields,
  attachmentReference,
} from "../src/pdf-attachment-values.js";
import { formatClassicXref, readClassicSource } from "../src/pdf-classic-xref.js";
import { decodePdfStringBytes, encodePdfUnicodeString } from "../src/pdf-dict-strip.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { restorePageInfo } from "../src/worker/pdf-page-info.js";

interface Fixture {
  source?: boolean;
  info?: string;
  stale?: boolean;
  encrypted?: boolean;
}

function fixture({ source = false, info, stale, encrypted }: Fixture) {
  let pdf = "%PDF-1.7\n";
  const offsets = new Map<number, number>();
  const generations = new Map<number, number>();
  function add(id: number, body: string, generation = 0) {
    offsets.set(id, pdf.length);
    generations.set(id, generation);
    pdf += `${id} ${generation} obj\n${body}\nendobj\n`;
  }
  add(1, "<< /Type /Catalog /Pages 2 0 R >>", 2);
  add(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  add(3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>");
  const content = source ? "% Original page only\nq Q" : "% Imported page\nq Q";
  add(4, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  const id = source ? 6 : 5;
  const gen = source ? 3 : 4;
  if (info) add(id, `% Metadata\n<< ${info} >>`, gen);
  if (source) {
    add(7, "% Indirect value\n(Example)", 2);
    add(8, "(Unrelated)", 1);
  } else {
    add(6, "(Reserved destination object)");
  }
  const infoRef = info ? ` /Info ${id} ${stale ? 0 : gen} R` : "";
  const ids = source ? "[<0001><0002>]" : "[<0003>(A]B)]";
  const encrypt = encrypted ? " /Encrypt 9 0 R" : "";
  const start = pdf.length;
  pdf += formatClassicXref(offsets, generations);
  pdf += `trailer\n<< /Root 1 2 R /Size 14 /ID ${ids}${infoRef}${encrypt} >>\nstartxref\n${start}\n%%EOF`;
  return encodeRawLatin1(pdf);
}

function checkOutput(bytes: Uint8Array, previous: Uint8Array, id: number, generation: number) {
  const { fields, objects, prevXref } = readClassicSource(bytes);
  const byId = new Map(objects.map((obj) => [obj.objectNumber, obj]));
  const info = attachmentReference(fields.get("Info"), byId);
  if (!info) throw new Error("Output has no active document information dictionary");
  expect(fields.get("Info")).toBe(`${id} ${generation} R`);
  expect(fields.get("Root")).toBe("1 2 R");
  expect(fields.get("ID")).toBe("[<0003>(A]B)]");
  expect(fields.get("Size")).toBe(String(Math.max(14, id + 1)));
  const xref = decodeRawLatin1(bytes.subarray(prevXref));
  const row = `${String(previous.length + 1).padStart(10, "0")} ${String(generation).padStart(5, "0")} n `;
  expect(xref.startsWith("xref\n")).toBe(true);
  expect(xref).toContain(`\n${id} 1\n${row}\n`);
  expect(xref).toContain(`/Prev ${readClassicSource(previous).prevXref}`);
  expect(decodeRawLatin1(bytes.subarray(previous.length))).toMatch(
    new RegExp(`^\\n${id} ${generation} obj\\n`),
  );
  expect(bytes.subarray(0, previous.length)).toEqual(previous);
  expect(decodeRawLatin1(byId.get(6)?.bodyBytes ?? new Uint8Array())).toContain(
    "Reserved destination object",
  );
  return attachmentFields(attachmentDictionary(info));
}

describe("document information on extracted pages (#1425)", () => {
  it("replaces generated /Info, retaining destination generations and source string bytes", () => {
    const entries = new Map([
      ["Title", "(Sample \\(A\\) \\\\ (B) 50% \\101)"],
      ["Author", encodePdfUnicodeString("한글 예시")],
      ["Creator", "(Synthetic creator)"],
      ["Producer", "(Synthetic producer)"],
      ["Subject", "(Line one\\nLine two)"],
      ["Keywords", "(One, Two)"],
      ["CreationDate", "(D:20240101120000Z)"],
      ["ModDate", "(D:20240201120000Z)"],
      ["Custom#20Value", "(\x80\x95\xff)"],
      ["Empty", "()"],
    ]);
    const info = [...entries].map(([key, value]) => `/${key}${value}`).join("");
    const source = fixture({ source: true, info });
    const result = fixture({ info: "/Creator (PDFium) /Title (Generated) /Extra (Other)" });
    const sourceBefore = source.slice();
    const resultBefore = result.slice();
    const bytes = restorePageInfo(result, source);
    expect(source).toEqual(sourceBefore);
    expect(result).toEqual(resultBefore);
    const output = checkOutput(bytes, result, 5, 4);
    expect(output).toEqual(entries);
    expect(decodePdfStringBytes(output.get("Title") ?? "")).toBe("Sample (A) \\ (B) 50% A");
    expect(decodePdfStringBytes(output.get("Author") ?? "")).toBe("한글 예시");
  });

  it("resolves only matching-generation strings and never imports source objects", () => {
    const source = fixture({
      source: true,
      info: [
        "/Title 7 2 R /Author 8 0 R /Subject (See 3 0 R)",
        "/Custom 3 0 R /Contents 4 0 R /Absent 19 0 R",
        "/Other << /Title (Nested) >> /Related [3 0 R] /Number 42 /Flag true",
      ].join(" "),
    });
    const result = fixture({});
    const bytes = restorePageInfo(result, source);
    expect(checkOutput(bytes, result, 14, 3)).toEqual(
      new Map([
        ["Title", "(Example)"],
        ["Subject", "(See 3 0 R)"],
      ]),
    );
    expect(decodeRawLatin1(bytes)).not.toMatch(/Original page only|Unrelated|Nested/);
    expect(readClassicSource(bytes).objects.map((obj) => obj.objectNumber)).toEqual([
      1, 2, 3, 4, 6, 14,
    ]);
  });

  it("avoids overwriting the object referenced by a stale destination generation", () => {
    const result = fixture({ info: "/Creator (Previous)", stale: true });
    const source = fixture({ source: true, info: "/Title (Example)" });
    const output = checkOutput(restorePageInfo(result, source), result, 14, 3);
    expect(output.get("Title")).toBe("(Example)");
  });

  it.each([
    { source: true },
    { source: true, info: "/Title (Stale)", stale: true },
    { source: true, info: "/Title (Encrypted)", encrypted: true },
    { source: true, info: "/Custom 3 0 R /Other [4 0 R]" },
  ])("leaves the result alone without usable source strings %#", (input) => {
    const result = fixture({ info: "/Creator (PDFium)" });
    expect(restorePageInfo(result, fixture(input))).toBe(result);
  });

  it("does not append cleartext to a protected destination", () => {
    const result = fixture({ encrypted: true });
    const source = fixture({ source: true, info: "/Title (Sample)" });
    expect(restorePageInfo(result, source)).toBe(result);
  });
});

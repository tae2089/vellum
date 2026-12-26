import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readPdfForRewrite } from "../src/pdf-classic-xref.js";
import { splitObjectStream } from "../src/pdf-object-parser.js";
import { parseAllPdfObjects, resolveRewriteObjects } from "../src/pdf-objstm.js";
import { optimizePdfBytes, optimizePdfBytesAsync } from "../src/pdf-optimizer.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { tagPdfForPdfUa } from "../src/pdf-ua-tagger.js";

const invalid = expect.objectContaining({ name: "VellumError", code: "PAGE_OPERATION_FAILED" });
type Entry = [type: number, position: number, index: number];

function stream(dict: string, payload: string) {
  return `<< ${dict} /Length ${payload.length} >>\nstream\n${payload}\nendstream`;
}

// A complete one-page PDF with two compressed objects, an ordinary page and a
// nonzero-generation Info dictionary. All byte positions follow the actual layout.
function revision({
  editRows,
  container = "/N 2",
  trailer = "",
}: {
  editRows?: (rows: Entry[]) => void;
  container?: string;
  trailer?: string;
} = {}) {
  let text = "%PDF-1.5\n";
  const entries: Entry[] = [
    [0, 0, 65535],
    [2, 4, 0],
    [2, 4, 1],
  ];
  const add = (id: number, body: string, generation = 0) => {
    entries[id] = [1, text.length, generation];
    text += `${id} ${generation} obj\n${body}\nendobj\n`;
  };
  const catalog = "<< /Type /Catalog /Pages 2 0 R >>\n";
  const pages = "<< /Type /Pages /Count 1 /Kids [3 0 R] >>\n";
  const header = `1 0 2 ${catalog.length} `;
  add(3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 210 297] >>");
  add(4, stream(`/Type /ObjStm /First ${header.length} ${container}`, header + catalog + pages));
  add(5, "<< /Title (Original) >>", 3);
  const start = text.length;
  entries[6] = [1, start, 0];
  editRows?.(entries);
  const rows = new Uint8Array(entries.length * 7);
  const view = new DataView(rows.buffer);
  entries.forEach(([type, position, index], id) => {
    view.setUint8(id * 7, type);
    view.setUint32(id * 7 + 1, position);
    view.setUint16(id * 7 + 5, index);
  });
  const fields = `/Type /XRef /Size 7 /Root 1 0 R /Info 5 3 R /ID [<1234><5678>] /W [1 4 2] ${trailer}`;
  add(6, stream(fields, decodeRawLatin1(rows)));
  return { text: `${text}startxref\n${start}\n%%EOF\n`, start };
}

function rewrite(bytes: Uint8Array) {
  const original = bytes.slice();
  const result = resolveRewriteObjects(bytes);
  if (!result) throw new Error("Expected an indexed PDF with object or cross-reference streams");
  expect(bytes).toEqual(original);
  return result;
}

describe("current objects for full PDF rewrites (#1149)", () => {
  it("expands the original PDF 1.5 Flate and PNG-predicted xref fixture", () => {
    const path = new URL("../../../tests/fixtures/rewrite-streams.pdf", import.meta.url);
    const bytes = new Uint8Array(readFileSync(path));
    const { objects, trailer } = rewrite(bytes);
    expect(objects.map((obj) => obj.objectNumber)).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
    expect(decodeRawLatin1(objects[0].bodyBytes)).toContain("/Type /Catalog");
    expect(objects.slice(-2).every((obj) => splitObjectStream(obj.bodyBytes))).toBe(true);
    expect(trailer).toContain("/Size 11");
    expect(trailer).toContain("/Root 2 0 R");
    expect(trailer).toContain("/Info 7 0 R");
    expect(trailer).toMatch(/\/ID\s*\[<[0-9a-f]+><[0-9a-f]+>\]/i);
    expect(trailer).not.toMatch(/\/(?:Type|W|Filter|Length|DecodeParms)\b/);
  });

  it("leaves classic documents and ordinary data containing stream names alone", () => {
    const data = stream(
      "/Details << /Type /XRef >> /Label (/Type /ObjStm)",
      "BT (/Type /XRef and /ObjStm) Tj ET",
    );
    const bytes = encodeRawLatin1(`%PDF-1.4\n1 0 obj\n${data}\nendobj\n%%EOF\n`);
    expect(resolveRewriteObjects(bytes)).toBeNull();
    expect(resolveRewriteObjects(encodeRawLatin1("%PDF-1.4\n%%EOF\n"))).toBeNull();
  });

  it("keeps active generations, removes containers and leaves the metadata view unchanged", () => {
    const bytes = encodeRawLatin1(revision().text);
    const { objects, trailer } = rewrite(bytes);
    expect(
      objects.map(({ objectNumber, generationNumber }) => [objectNumber, generationNumber]),
    ).toEqual([
      [1, 0],
      [2, 0],
      [3, 0],
      [5, 3],
    ]);
    expect(trailer).toContain("/Info 5 3 R");
    expect(parseAllPdfObjects(bytes).map((obj) => obj.objectNumber)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("resolves a standalone xref stream without any compressed objects", () => {
    const header = "%PDF-1.5\n";
    const catalog = `${header}1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`;
    const pages = `${catalog}2 0 obj\n<< /Type /Pages /Count 0 /Kids [] >>\nendobj\n`;
    const rows = Uint8Array.of(
      0,
      0,
      255,
      255,
      1,
      header.length,
      0,
      0,
      1,
      catalog.length,
      0,
      0,
      1,
      pages.length,
      0,
      0,
    );
    const index = stream("/Type /XRef /Size 4 /Root 1 0 R /W [1 1 2]", decodeRawLatin1(rows));
    const pdf = encodeRawLatin1(
      `${pages}3 0 obj\n${index}\nendobj\nstartxref\n${pages.length}\n%%EOF\n`,
    );
    const { objects, trailer } = rewrite(pdf);
    expect(objects.map((obj) => obj.objectNumber)).toEqual([1, 2]);
    expect(trailer).toContain("/Size 4");
  });

  it("reads a PDFium-style classic table with an unused xref stream (#1442)", () => {
    const header = "%PDF-1.7\n";
    const catalog = `${header}1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`;
    const pages = `${catalog}2 0 obj\n<< /Type /Pages /Count 0 /Kids [] >>\nendobj\n`;
    const old = stream("/Type /XRef /Size 1 /W [1 1 2]", "\x00\x00\xff\xff");
    const body = `${pages}3 0 obj\n${old}\nendobj\n`;
    const rows = [header.length, catalog.length, pages.length]
      .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
      .join("");
    const pdf = encodeRawLatin1(
      `${body}xref\n0 4\n0000000000 65535 f \n${rows}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF\n`,
    );
    const { objects, trailer } = rewrite(pdf);
    expect(objects.map((obj) => obj.objectNumber)).toEqual([1, 2]);
    expect(trailer).toContain("/Root 1 0 R");
  });

  it("prefers hybrid stream positions and the primary table's trailer fields", () => {
    const { text, start } = revision();
    const prefix = text.slice(0, text.indexOf("startxref"));
    const tail =
      "xref\n0 3\n0000000000 65535 f \n0000000000 00000 f \n0000000000 00000 f \n" +
      `trailer\n<< /Size 7 /Root 1 0 R /ID [<1234><9abc>] /XRefStm ${start} >>\n` +
      `startxref\n${prefix.length}\n%%EOF\n`;
    const { objects, trailer } = rewrite(encodeRawLatin1(prefix + tail));
    expect(objects.map((obj) => obj.objectNumber)).toEqual([1, 2, 3, 5]);
    expect(trailer).toContain("/Info 5 3 R");
    expect(trailer).toContain("/ID [<1234><9abc>]");
    expect(trailer).not.toContain("/XRefStm");
  });

  it("omits a superseded Info object explicitly freed in the last table", () => {
    const { text, start } = revision();
    const tail =
      "xref\n5 1\n0000000000 00004 f \n" +
      `trailer\n<< /Size 7 /Info null /Prev ${start} >>\nstartxref\n${text.length}\n%%EOF\n`;
    const { objects, trailer } = rewrite(encodeRawLatin1(text + tail));
    expect(objects.map((obj) => obj.objectNumber)).toEqual([1, 2, 3]);
    expect(trailer).not.toContain("/Info 5 3 R");
  });

  it("applies a later table revision and inherits only absent trailer fields", () => {
    const { text, start } = revision();
    const pages = `${text}2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 /Label (new) >>\nendobj\n`;
    const info = `${pages}5 4 obj\n<< /Title (Replacement) >>\nendobj\n`;
    const tail =
      `xref\n2 1\n${String(text.length).padStart(10, "0")} 00000 n \n` +
      `5 1\n${String(pages.length).padStart(10, "0")} 00004 n \n` +
      `trailer\n<< /Size 7 /Info 5 4 R /Prev ${start} >>\nstartxref\n${info.length}\n%%EOF\n`;
    const { objects, trailer } = rewrite(encodeRawLatin1(info + tail));
    expect(objects.map((obj) => obj.objectNumber)).toEqual([1, 2, 3, 5]);
    expect(decodeRawLatin1(objects[1].bodyBytes)).toContain("/Label (new)");
    expect(objects[3].generationNumber).toBe(4);
    expect(trailer).toContain("/Root 1 0 R");
    expect(trailer).toContain("/Info 5 4 R");
    expect(trailer).toContain("/ID [<1234><5678>]");
    expect(trailer).not.toMatch(/\/Prev|\/XRefStm/);
  });

  it.each([
    ["ordinary object offset", 3, [1, 1, 0]],
    ["ordinary object generation", 5, [1, null, 2]],
    ["compressed slot", 2, [2, 4, 0]],
    ["missing compressed slot", 2, [2, 4, 2]],
    ["ordinary object as container", 2, [2, 3, 1]],
    ["missing container", 4, [0, 0, 1]],
    ["missing catalog", 1, [0, 0, 1]],
  ] as const)("rejects an unresolved %s instead of rewriting partial metadata", (_, id, entry) => {
    const { text } = revision({
      editRows(rows) {
        rows[id] = [entry[0], entry[1] ?? rows[id][1], entry[2]];
      },
    });
    const bytes = encodeRawLatin1(text);
    const original = bytes.slice();
    expect(() => resolveRewriteObjects(bytes)).toThrowError(invalid);
    expect(bytes).toEqual(original);
  });

  it("requires a usable index even when metadata extraction can fall back to physical order", () => {
    const { text } = revision();
    const bytes = encodeRawLatin1(text.slice(0, text.indexOf("6 0 obj")));
    expect(parseAllPdfObjects(bytes).map((obj) => obj.objectNumber)).toEqual([1, 2, 3, 4, 5]);
    expect(() => resolveRewriteObjects(bytes)).toThrowError(invalid);
  });

  it.each([
    { container: "/N 2 /Filter /LZWDecode" },
    { trailer: "/Filter /LZWDecode" },
    { trailer: "/Prev (unknown)" },
  ])("refuses an unsupported container or unresolved previous revision %#", (options) => {
    expect(() => resolveRewriteObjects(encodeRawLatin1(revision(options).text))).toThrowError(
      invalid,
    );
  });

  it("preserves the existing object-stream budget error", () => {
    const { text } = revision({ container: "/N 8193" });
    expect(() => resolveRewriteObjects(encodeRawLatin1(text))).toThrowError(
      expect.objectContaining({ code: "PDF_DATA_LIMIT_EXCEEDED" }),
    );
  });
});

it("does not truncate a literal string with a closing bracket inside a trailer ID", async () => {
  const id = "[(A]B)(C)]";
  const input = encodeRawLatin1(revision().text.replace("[<1234><5678>]", id));
  const asyncResult = await optimizePdfBytesAsync(input, { downsampleDpi: 144 });
  for (const { bytes } of [optimizePdfBytes(input), asyncResult]) {
    const result = readPdfForRewrite(bytes);
    expect(result.fields.get("ID")).toBe(id);
    expect(result.fields.get("Info")).toBe("5 3 R");
    expect(result.compressed).toBe(false);
  }
});

it("keeps the source bytes on an incremental tag update and can rewrite the combined result", () => {
  const original = new Uint8Array(
    readFileSync(new URL("../../../tests/fixtures/rewrite-streams.pdf", import.meta.url)),
  );
  const tagged = tagPdfForPdfUa(original);
  expect(tagged.subarray(0, original.length)).toEqual(original);
  const { bytes } = optimizePdfBytes(tagged);
  const { objects, fields, compressed } = readPdfForRewrite(bytes);
  expect(compressed).toBe(false);
  expect(fields.get("Root")).toBe("2 0 R");
  const catalog = objects.find((obj) => obj.objectNumber === 2);
  expect(decodeRawLatin1(catalog?.bodyBytes ?? new Uint8Array())).toContain("/StructTreeRoot");
  expect(
    objects.filter((o) => /\/Type\s*\/Page\b/.test(decodeRawLatin1(o.bodyBytes))),
  ).toHaveLength(2);
});

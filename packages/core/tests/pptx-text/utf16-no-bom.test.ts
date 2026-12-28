import { describe, expect, it } from "vitest";
import { DocxDocumentAdapter } from "../../src/adapters/docx/docx-adapter.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { listZipEntries, readZipEntryText } from "../../src/adapters/office-zip.js";

const utf16 = (text: string, bigEndian: boolean, bom = false) => {
  const units = bom ? `\ufeff${text}` : text;
  const out = new Uint8Array(units.length * 2);
  for (let i = 0; i < units.length; i++) {
    const code = units.charCodeAt(i);
    out[i * 2] = bigEndian ? code >> 8 : code & 0xff;
    out[i * 2 + 1] = bigEndian ? code & 0xff : code >> 8;
  }
  return out;
};
const read = async (name: string, data: Uint8Array) => {
  const bytes = buildStoredZip([{ name, data }]);
  const [entry] = listZipEntries(bytes);
  if (!entry) throw new Error("no entry");
  return readZipEntryText(bytes, entry);
};
const xml = '<?xml version="1.0" encoding="UTF-16"?><a>검토</a>';

describe("Office XML parts in UTF-16 without a byte order mark #3402", () => {
  it.each([
    ["little endian", false],
    ["big endian", true],
  ])("reads %s parts, with and without a declaration", async (_name, bigEndian) => {
    expect(await read("word/document.xml", utf16(xml, bigEndian))).toContain("<a>검토</a>");
    expect(await read("word/_rels/a.rels", utf16("<a>검토</a>", bigEndian))).toBe("<a>검토</a>");
  });

  it("opens a DOCX whose body is such a part", async () => {
    const body =
      '<?xml version="1.0" encoding="UTF-16LE"?><w:document><w:body><w:p><w:r><w:t>검토</w:t></w:r></w:p></w:body></w:document>';
    const bytes = buildStoredZip([{ name: "word/document.xml", data: utf16(body, false) }]);
    const adapter = new DocxDocumentAdapter();
    await adapter.load({ bytes, fileName: "a.docx" }, {});
    expect((await adapter.getPageText(0)).fullText).toContain("검토");
  });

  // The usual encodings keep reading as before.
  it("keeps UTF-8, with or without its mark, and marked UTF-16", async () => {
    const plain = new TextEncoder().encode("<a>검토</a>");
    expect(await read("word/document.xml", plain)).toBe("<a>검토</a>");
    expect(await read("word/document.xml", new Uint8Array([0xef, 0xbb, 0xbf, ...plain]))).toBe(
      "<a>검토</a>",
    );
    expect(await read("word/document.xml", utf16("<a>검토</a>", false, true))).toBe("<a>검토</a>");
    expect(await read("word/document.xml", utf16("<a>검토</a>", true, true))).toBe("<a>검토</a>");
  });
});

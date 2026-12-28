import { describe, expect, it } from "vitest";
import { DocxDocumentAdapter } from "../../src/adapters/docx/docx-adapter.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { decodeRawLatin1 } from "../../src/pdf-raw-latin1.js";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

async function exported(sectPr: string) {
  const lines = Array.from(
    { length: 140 },
    (_, i) => `<w:p><w:r><w:t>line ${i + 1}</w:t></w:r></w:p>`,
  ).join("");
  const files = {
    "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
    "word/document.xml": `<w:document xmlns:w="${W}"><w:body>${lines}<w:sectPr>${sectPr}</w:sectPr></w:body></w:document>`,
  };
  const bytes = buildStoredZip(
    Object.entries(files).map(([name, xml]) => ({ name, data: new TextEncoder().encode(xml) })),
  );
  const adapter = new DocxDocumentAdapter();
  await adapter.load({ bytes, fileName: "a.docx" }, {});
  return decodeRawLatin1(await adapter.saveDocument({ format: "pdf" }));
}

const rule = / rg [\d.]+ [\d.]+ 0\.75 [\d.]+ re f/;
const number = /BT \/F1 9\.0 Tf 0\.278 0\.333 0\.412 rg [^\n]*\((\d+)\) Tj/g;

describe("#3471 column rules and line numbers in a PDF exported from DOCX", () => {
  it("draws the line between columns and numbers the lines", async () => {
    const pdf = await exported(
      '<w:cols w:num="2" w:sep="1" w:space="720"/><w:lnNumType w:countBy="5"/>',
    );
    expect(pdf).toMatch(rule);
    const numbers = [...pdf.matchAll(number)].map((m) => Number(m[1]));
    expect(numbers.slice(0, 3)).toEqual([5, 10, 15]);
    // The second page is numbered too, from its own start.
    expect(numbers.slice(-2)).toEqual([5, 10]);
  });

  it("adds neither to ordinary columns or an ordinary page", async () => {
    for (const setup of ["", '<w:cols w:num="2" w:space="720"/>']) {
      const pdf = await exported(setup);
      expect(pdf).not.toMatch(rule);
      expect([...pdf.matchAll(number)]).toHaveLength(0);
    }
  });
});
